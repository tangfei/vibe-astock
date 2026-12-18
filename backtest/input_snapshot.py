"""冻结输入快照 —— 把一次日线回测的「最终输入」冻成确定性、可校验的快照,支撑离线重放。

    ref = freeze_inputs(run_dir, frames, metadata)   # 引擎取完数、策略消费之前
    frames = read_inputs(run_dir, ref)               # 重放:只读快照

纪律(每一条都对应一种「重放出来的东西看着正常、其实不是那次运行」的失败):

- **确定性**:manifest 是规范化 JSON(键排序、无时间戳、无本机路径)。相同输入重复冻结
  得到相同 ``snapshot_id`` —— 重放的确定性校验(re-freeze 后指纹一致)靠这条成立;
- **内容寻址**:`snapshot_id` 取自 manifest 内容哈希前 16 位。改一根 bar、换一个元数据
  字段,指纹就变;篡改帧文件 / manifest、缺文件、版本不符,读取时全部拒绝;
- **路径纪律**:manifest 里的帧文件名只能指向快照目录内部 —— 单段相对名,`../`、绝对
  路径、反斜杠、符号链接逃逸一律拒绝;`snapshot_id` 本身也只认 ``snap-<16 hex>``;
- **JSON 表,不用 pickle**:读快照不执行任何字节码,坏文件最多是解析失败;
- **无凭据、无绝对路径**:只有行情、元数据与相对 ``raw_refs``。快照留在账户私有目录
  (``VRA_DATA_ROOT`` 下的 ``backtest-runs/``),不对外;
- **空契约显式**:没帧不叫快照;NaN → null 并在 manifest 里计数,±inf 直接拒 ——
  「取不到的写成空」是这条链上所有读数共用的规矩。
"""

from __future__ import annotations

import hashlib
import inspect
import json
import math
import re
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, Mapping, Optional

import numpy as np
import pandas as pd

from backtest.loader import (
    INDEX_PREFIX,
    SUPPORTED_INTERVALS,
    LoaderError,
    canonical_code,
)

SCHEMA_VERSION = 1
_SNAPSHOT_ID_RE = re.compile(r"^snap-[0-9a-f]{16}$")
_FRAME_DTYPE_OK = frozenset({"float64", "int64", "bool", "str", "object"})


class SnapshotError(RuntimeError):
    """快照写不下、读不出、对不上 —— 一律显式失败,不静默降级成「大概还是那份数据」。"""


@dataclass(frozen=True)
class SnapshotRef:
    """一份快照的引用 —— 进 run_card 的 ``reproducibility.input_snapshot``。"""

    schema_version: int
    snapshot_id: str
    manifest_sha256: str

    def to_dict(self) -> Dict[str, Any]:
        return {"schema_version": self.schema_version, "snapshot_id": self.snapshot_id,
                "manifest_sha256": self.manifest_sha256}

    @classmethod
    def from_dict(cls, d: Mapping[str, Any]) -> "SnapshotRef":
        if not isinstance(d, Mapping):
            raise SnapshotError("快照引用不是对象")
        sv, sid, sha = d.get("schema_version"), d.get("snapshot_id"), d.get("manifest_sha256")
        if sv != SCHEMA_VERSION:
            raise SnapshotError(f"快照引用版本不符:{sv!r}(本实现是 {SCHEMA_VERSION})")
        if not isinstance(sid, str) or not _SNAPSHOT_ID_RE.match(sid):
            raise SnapshotError(f"snapshot_id 非法:{sid!r}")
        if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha):
            raise SnapshotError(f"manifest_sha256 非法:{sha!r}")
        return cls(int(sv), sid, sha)


def _canonical(obj: Any) -> bytes:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _column_dtype(df: pd.DataFrame, col: str) -> str:
    dtype = str(df[col].dtype)
    if dtype not in _FRAME_DTYPE_OK:
        raise SnapshotError(f"列 {col} 的类型 {dtype} 不支持冻结 —— 快照只收数值与文本列")
    return dtype


def _cell(v: Any, col: str) -> Any:
    """一个单元格 → JSON 安全值。NaN/NA → null;±inf 拒(价格体积不该有无穷大)。"""
    if v is None or v is pd.NA or (isinstance(v, float) and math.isnan(v)):
        return None
    if isinstance(v, (np.floating, float)):
        f = float(v)
        if math.isnan(f):
            return None
        if math.isinf(f):
            raise SnapshotError(f"列 {col} 含无穷大 —— 冻结拒绝,不把它悄悄换成 null 冒充行情")
        return f
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, np.bool_):
        return bool(v)
    if isinstance(v, (int, bool, str)):
        return v
    raise SnapshotError(f"列 {col} 里有不支持的值类型:{type(v).__name__}")


def _frame_payload(df: pd.DataFrame, code: str) -> Dict[str, Any]:
    if not isinstance(df, pd.DataFrame):
        raise SnapshotError(f"{code} 不是 DataFrame")
    if not isinstance(df.index, pd.DatetimeIndex):
        raise SnapshotError(f"{code} 的索引不是时间索引 —— 快照只冻结日线 bar 序列")
    if df.index.dtype != "datetime64[ns]":
        # 与 loader._to_ns_index 同一纪律:分辨率钉死在纳秒,重放端不再猜
        df = df.copy()
        df.index = df.index.astype("datetime64[ns]")
    index_values = [ts.isoformat() for ts in df.index]
    columns = []
    for col in df.columns:
        dtype = _column_dtype(df, col)
        columns.append({"name": str(col), "dtype": dtype, "values": [_cell(v, str(col)) for v in df[col].tolist()]})
    return {"index": {"name": df.index.name, "dtype": "datetime64[ns]",
                      "freq": df.index.freqstr, "values": index_values},
            "columns": columns}


def _frame_from_payload(payload: Mapping[str, Any]) -> pd.DataFrame:
    idx_spec = payload.get("index") or {}
    if idx_spec.get("dtype") != "datetime64[ns]":
        raise SnapshotError(f"快照索引类型不是 datetime64[ns]:{idx_spec.get('dtype')!r}")
    values = idx_spec.get("values") or []
    freq = idx_spec.get("freq")
    try:
        index = pd.DatetimeIndex(values, name=idx_spec.get("name"), freq=freq)
    except (ValueError, TypeError) as exc:
        raise SnapshotError(f"快照索引与频率不符:{freq!r}") from exc
    if index.dtype != "datetime64[ns]":
        index = index.astype("datetime64[ns]")
    columns: Dict[str, pd.Series] = {}
    order = []
    for spec in payload.get("columns") or []:
        dtype = spec.get("dtype")
        if dtype not in _FRAME_DTYPE_OK:
            raise SnapshotError(f"快照列类型 {dtype!r} 不支持")
        values = spec.get("values") or []
        # 🔴 Series 必须带着时间索引构造:先建 RangeIndex 再交给 DataFrame(index=...)
        #    会触发**索引对齐**,对齐不上就整列 NaN —— 快照读出来一份"全是空的正常表"。
        series = pd.Series(values, index=index, dtype=dtype)
        columns[spec["name"]] = series
        order.append(spec["name"])
    df = pd.DataFrame(columns)
    return df[order] if order else df


def freeze_inputs(run_dir: Path | str, frames: Mapping[str, pd.DataFrame],
                  metadata: Mapping[str, Any]) -> SnapshotRef:
    """把 ``frames`` 冻结到 ``run_dir/snapshots/<snapshot_id>/``,返回引用。

    相同 (frames, metadata) 重复冻结得到相同引用(幂等:目录已存在且摘要一致就直接复用);
    已存在但内容不同 → 拒绝,不覆盖。
    """
    run_dir = Path(run_dir)
    run_dir.mkdir(parents=True, exist_ok=True)
    if not frames:
        raise SnapshotError("没有帧可冻结 —— 空快照不是快照")
    codes = sorted(str(c) for c in frames)
    if len(set(codes)) != len(codes):
        raise SnapshotError("帧代码有重复")
    meta = dict(metadata or {})
    try:
        json.dumps(meta, allow_nan=False)          # 元数据必须 JSON 安全(含 NaN 也拒)
    except (TypeError, ValueError) as exc:
        raise SnapshotError(f"metadata 不是 JSON 安全的:{exc}") from exc

    payloads = {code: _frame_payload(frames[code], code) for code in codes}
    prov_map = meta.get("provenance") or {}
    entries = []
    for i, code in enumerate(codes):
        payload = payloads[code]
        values = payload["index"]["values"]
        columns = payload["columns"]
        entries.append({
            "code": code,
            "role": "benchmark" if code.startswith(INDEX_PREFIX) else "stock",
            "file": f"frames/{i:03d}.json",
            "sha256": hashlib.sha256(_canonical(payload)).hexdigest(),
            "rows": len(values),
            "columns": [c["name"] for c in columns],
            "nulls": {c["name"]: sum(1 for v in c["values"] if v is None)
                      for c in columns if any(v is None for v in c["values"])},
            "date_range": [values[0], values[-1]] if values else [None, None],
            "provenance": prov_map.get(code),
        })
    core = {"schema_version": SCHEMA_VERSION, "metadata": meta, "frames": entries}
    snapshot_id = "snap-" + hashlib.sha256(_canonical(core)).hexdigest()[:16]
    manifest = dict(core)
    manifest["snapshot_id"] = snapshot_id
    manifest_blob = _canonical(manifest)
    ref = SnapshotRef(SCHEMA_VERSION, snapshot_id, hashlib.sha256(manifest_blob).hexdigest())

    snap_root = run_dir / "snapshots"
    final = snap_root / snapshot_id
    if final.is_dir():
        existing = final / "manifest.json"
        if existing.is_file() and hashlib.sha256(existing.read_bytes()).hexdigest() == ref.manifest_sha256:
            return ref                              # 幂等:同一份内容,直接复用
        raise SnapshotError(f"快照目录已存在但内容不同:{snapshot_id} —— 不覆盖,先弄清哪份才是你要的")
    snap_root.mkdir(parents=True, exist_ok=True)
    tmp = snap_root / f".tmp-{uuid.uuid4().hex}"
    tmp.mkdir()
    (tmp / "frames").mkdir()
    for entry, code in zip(entries, codes):
        rel = str(entry["file"])          # "frames/NNN.json",freeze 自己生成的单段名字
        (tmp / rel).write_bytes(_canonical(payloads[code]))
    (tmp / "manifest.json").write_bytes(manifest_blob)
    tmp.rename(final)                               # 同盘 rename:要么整份在,要么整份不在
    try:
        read_manifest(run_dir, ref)                 # 发布自检:路径 / 缺文件当场发现
    except SnapshotError:
        shutil.rmtree(final, ignore_errors=True)
        raise
    return ref


def read_manifest(run_dir: Path | str, ref: SnapshotRef) -> Dict[str, Any]:
    """读并校验 manifest:摘要一致、版本一致、每个帧路径都在快照目录内部。"""
    if not isinstance(ref, SnapshotRef):
        raise SnapshotError("快照引用必须是 SnapshotRef")
    if not _SNAPSHOT_ID_RE.match(ref.snapshot_id):
        raise SnapshotError(f"snapshot_id 非法:{ref.snapshot_id!r}")
    snap_dir = Path(run_dir) / "snapshots" / ref.snapshot_id
    manifest_path = snap_dir / "manifest.json"
    if not manifest_path.is_file():
        raise SnapshotError(f"找不到快照 {ref.snapshot_id}")
    blob = manifest_path.read_bytes()
    if hashlib.sha256(blob).hexdigest() != ref.manifest_sha256:
        raise SnapshotError("manifest 与登记的摘要不一致 —— 快照被改过,或摘要被换过")
    try:
        manifest = json.loads(blob.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise SnapshotError(f"manifest 不是合法 JSON:{exc}") from exc
    if not isinstance(manifest, dict):
        raise SnapshotError("manifest 不是 JSON 对象")
    if manifest.get("schema_version") != SCHEMA_VERSION:
        raise SnapshotError(f"快照版本不符:{manifest.get('schema_version')!r}(本实现是 {SCHEMA_VERSION})")
    if manifest.get("snapshot_id") != ref.snapshot_id:
        raise SnapshotError("manifest 里的 snapshot_id 与引用不符")
    entries = manifest.get("frames")
    if not isinstance(entries, list) or not entries:
        raise SnapshotError("manifest 里没有帧 —— 空快照不是快照")
    snap_dir_resolved = snap_dir.resolve()
    seen = set()
    for entry in entries:
        if not isinstance(entry, dict):
            raise SnapshotError("manifest 的帧条目不是对象")
        code = entry.get("code")
        if not isinstance(code, str) or not code:
            raise SnapshotError("manifest 帧条目缺代码")
        if code in seen:
            raise SnapshotError(f"manifest 帧条目重复:{code}")
        seen.add(code)
        rel = entry.get("file")
        if not isinstance(rel, str) or not rel or "\\" in rel:
            raise SnapshotError(f"帧路径非法:{rel!r}")
        parts = rel.split("/")
        if any(p in ("", ".", "..") for p in parts):
            raise SnapshotError(f"帧路径逃出快照目录:{rel!r}")
        sha = entry.get("sha256")
        if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha):
            raise SnapshotError(f"帧摘要缺失或非法:{code}")
        # 🔴 这里**不查** target.is_absolute():snap_dir 本身就是绝对路径,joinpath 出来
        #    在 Windows 上恒为绝对 —— 查它等于全拒。绝对路径的 rel 已被上面的
        #    空段 / 反斜杠检查挡住; containment 用 resolve 后逐段比对兜底(符号链接逃逸也归它管)。
        target = snap_dir.joinpath(*parts)
        if not target.resolve().is_relative_to(snap_dir_resolved):
            raise SnapshotError(f"帧路径逃出快照目录:{rel!r}")
        if not target.is_file():
            raise SnapshotError(f"缺帧文件:{code}({rel})")
    return manifest


def read_inputs(run_dir: Path | str, ref: SnapshotRef) -> Dict[str, pd.DataFrame]:
    """读回全部冻结帧(含逐文件摘要校验)。任何一处对不上都抛 SnapshotError。"""
    manifest = read_manifest(run_dir, ref)
    snap_dir = Path(run_dir) / "snapshots" / ref.snapshot_id
    out: Dict[str, pd.DataFrame] = {}
    for entry in manifest["frames"]:
        code = entry["code"]
        blob = (snap_dir / entry["file"]).read_bytes()
        if hashlib.sha256(blob).hexdigest() != entry["sha256"]:
            raise SnapshotError(f"帧文件与摘要不一致(被改过):{code}")
        try:
            payload = json.loads(blob.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise SnapshotError(f"帧文件不是合法 JSON:{code}") from exc
        out[code] = _frame_from_payload(payload)
    return out


class SnapshotLoader:
    """重放引擎眼里的「数据源」—— 只读快照里的帧,没有网络、没有子进程。

    接口对齐 :class:`backtest.loader.VibeLoader` 里引擎真正用到的那部分:
    ``fetch`` / ``cached_frame`` / ``failures`` / ``provenance`` / ``benchmark_*``。
    """

    name = "snapshot"

    def __init__(self, frames: Mapping[str, pd.DataFrame],
                 provenance: Optional[Mapping[str, Any]] = None,
                 benchmark_provenance: Optional[Mapping[str, Any]] = None) -> None:
        self.frames: Dict[str, pd.DataFrame] = {str(k): v for k, v in (frames or {}).items()}
        self.provenance: Dict[str, Any] = dict(provenance or {})
        self.benchmark_provenance: Dict[str, Any] = dict(benchmark_provenance or {})
        self.failures: Dict[str, str] = {}
        self.benchmark_failures: Dict[str, str] = {}

    def _resolve(self, code: str) -> tuple[Optional[pd.DataFrame], str]:
        df = self.frames.get(code)
        if df is not None:
            return df, code
        try:
            alt = canonical_code(code)
        except LoaderError:
            alt = None
        if alt and alt in self.frames:
            return self.frames[alt], alt
        return None, code

    def fetch(self, codes: Iterable[str], start_date: str, end_date: str,
              fields: Optional[Any] = None, interval: str = "1D") -> Dict[str, pd.DataFrame]:
        if interval not in SUPPORTED_INTERVALS:
            raise LoaderError(
                f"重放只做日线,读不到 {interval!r} 的数据 —— 冻结的输入里就没有它。"
            )
        out: Dict[str, pd.DataFrame] = {}
        for raw in codes:
            code = str(raw)
            df, key = self._resolve(code)
            if df is None:
                (self.benchmark_failures if code.startswith(INDEX_PREFIX) else self.failures)[code] = \
                    "快照里没有这根代码的帧"
                continue
            out[key] = df.copy()
        return out

    def cached_frame(self, code: str, start_date: Optional[str] = None,
                     end_date: Optional[str] = None) -> Optional[pd.DataFrame]:
        df, _ = self._resolve(str(code))
        return None if df is None else df.copy()


def engine_fingerprint(engine_cls: type) -> str:
    """引擎指纹 = 引擎目录下全部 ``.py`` 文件的内容哈希(按文件名排序)。

    ``base.py`` 的规则改动也算漂移 —— 重放宁可拒绝,也不在另一套引擎规则上算数字。
    """
    try:
        src = Path(inspect.getfile(engine_cls))
    except (TypeError, OSError) as exc:
        raise SnapshotError(f"引擎类没有源文件:{exc}") from exc
    digest = hashlib.sha256()
    for path in sorted(src.parent.glob("*.py")):
        digest.update(path.name.encode("utf-8"))
        digest.update(path.read_bytes())
    return digest.hexdigest()


def strategy_fingerprint(strategy_cls: type) -> str:
    """策略指纹 = 策略类源码的哈希。策略实现变了,重放拒绝。"""
    try:
        src = inspect.getsource(strategy_cls)
    except (TypeError, OSError) as exc:
        raise SnapshotError(f"读不到策略源码:{exc}") from exc
    return hashlib.sha256(src.encode("utf-8")).hexdigest()
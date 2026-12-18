"""冻结输入快照(Task 3)—— 相同输入相同指纹;篡改 / 缺文件 / 版本不符 / 逃逸路径全拒;
重放只读快照,不再碰网络。快照里只有行情与元数据:没有凭据、没有绝对路径、没有时间戳
(时间戳会让「相同输入重复冻结指纹相同」这条确定性契约失效)。"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from dataclasses import replace
from pathlib import Path

import pandas as pd
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from backtest.input_snapshot import (  # noqa: E402
    SCHEMA_VERSION,
    SnapshotError,
    SnapshotLoader,
    SnapshotRef,
    engine_fingerprint,
    freeze_inputs,
    read_inputs,
    read_manifest,
    strategy_fingerprint,
)
from backtest.loader import LoaderError, SymbolProvenance  # noqa: E402


def _frame(n=30, close0=10.0):
    idx = pd.date_range("2021-01-04", periods=n, freq="B", name="date").astype("datetime64[ns]")
    df = pd.DataFrame({
        "open": [close0] * n, "high": [close0 + 0.5] * n, "low": [close0 - 0.5] * n,
        "close": [close0] * n, "volume": list(range(n)),
        "raw_open": [close0 + 0.1] * n, "raw_pre_close": [close0] * n,
    }, index=idx)
    df["note"] = ["x"] * n
    return df


def _prov(code="600519.SH", endpoint="bs_kline_qfq"):
    return SymbolProvenance(code=code, market="a_share", endpoint=endpoint,
                            raw_refs=["raw/k.json"], rows=30, first_bar="2021-01-04",
                            last_bar="2021-02-16", halted_bars=0, note="", price_basis="baostock 前复权")


def _snap_dir(tmp_path, ref):
    return Path(tmp_path) / "snapshots" / ref.snapshot_id


def _rewrite_manifest(tmp_path, ref, mutate):
    """改 manifest 内容并把新摘要喂回 ref —— 让「路径 / 版本」校验成为第一个拦下它的关卡,
    而不是先被摘要不符挡掉(那样测的就不是路径纪律了)。"""
    mp = _snap_dir(tmp_path, ref) / "manifest.json"
    m = json.loads(mp.read_text(encoding="utf-8"))
    mutate(m)
    blob = json.dumps(m, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    mp.write_bytes(blob)
    return replace(ref, manifest_sha256=hashlib.sha256(blob).hexdigest())


# ── 确定性:相同输入重复冻结指纹相同 ──

def test_same_input_freezes_to_same_fingerprint(tmp_path):
    frames = {"600519.SH": _frame()}
    meta = {"strategy_key": "buy_and_hold", "strategy_params": {}, "config": {"codes": ["600519.SH"]}}
    r1 = freeze_inputs(tmp_path / "a", frames, meta)
    r2 = freeze_inputs(tmp_path / "b", frames, meta)
    assert r1 == r2
    assert r1.schema_version == SCHEMA_VERSION
    assert r1.snapshot_id.startswith("snap-") and len(r1.snapshot_id) == 21
    assert len(r1.manifest_sha256) == 64
    assert SnapshotRef.from_dict(r1.to_dict()) == r1
    # 同一目录重复冻结:幂等,不重写、不换 id
    r3 = freeze_inputs(tmp_path / "a", frames, meta)
    assert r3 == r1


def test_roundtrip_preserves_frames(tmp_path):
    frames = {"600519.SH": _frame(), "INDEX:sh000300": _frame(close0=20.0)}
    ref = freeze_inputs(tmp_path, frames, {})
    got = read_inputs(tmp_path, ref)
    assert set(got) == {"600519.SH", "INDEX:sh000300"}
    for code, df in frames.items():
        pd.testing.assert_frame_equal(got[code], df, check_dtype=True)


def test_one_changed_bar_changes_fingerprint(tmp_path):
    f = _frame()
    g = f.copy()
    g.loc[g.index[5], "close"] = 99.0
    a = freeze_inputs(tmp_path / "a", {"600519.SH": f}, {})
    b = freeze_inputs(tmp_path / "b", {"600519.SH": g}, {})
    assert a.snapshot_id != b.snapshot_id
    assert a.manifest_sha256 != b.manifest_sha256


def test_metadata_changes_change_fingerprint(tmp_path):
    frames = {"600519.SH": _frame()}
    a = freeze_inputs(tmp_path / "a", frames, {"strategy_key": "buy_and_hold"})
    b = freeze_inputs(tmp_path / "b", frames, {"strategy_key": "ma_cross"})
    assert a.snapshot_id != b.snapshot_id


# ── 空契约:没帧不叫快照;inf 不是 null ──

def test_freeze_without_frames_is_rejected(tmp_path):
    with pytest.raises(SnapshotError):
        freeze_inputs(tmp_path, {}, {})
    assert not (tmp_path / "snapshots").exists()


def test_inf_in_float_column_is_rejected(tmp_path):
    df = _frame()
    df.loc[df.index[7], "close"] = float("inf")
    with pytest.raises(SnapshotError):
        freeze_inputs(tmp_path, {"600519.SH": df}, {})
    # 序列化在写盘之前完成:被拒的冻结不留半成品
    assert not (tmp_path / "snapshots").exists()


def test_nan_becomes_null_and_is_counted(tmp_path):
    df = _frame()
    df.loc[df.index[3], "close"] = float("nan")
    df.loc[df.index[4], "raw_open"] = float("nan")
    ref = freeze_inputs(tmp_path, {"600519.SH": df}, {})
    entry = read_manifest(tmp_path, ref)["frames"][0]
    assert entry["nulls"].get("close") == 1
    assert entry["nulls"].get("raw_open") == 1
    got = read_inputs(tmp_path, ref)["600519.SH"]
    pd.testing.assert_frame_equal(got, df, check_dtype=True)
    assert got["close"].isna().sum() == 1


def test_text_na_roundtrips(tmp_path):
    df = _frame()
    df.loc[df.index[2], "note"] = None
    ref = freeze_inputs(tmp_path, {"600519.SH": df}, {})
    got = read_inputs(tmp_path, ref)["600519.SH"]
    assert got["note"].isna().sum() == 1


# ── 篡改与缺失 ──

def test_tampered_frame_is_rejected(tmp_path):
    ref = freeze_inputs(tmp_path, {"600519.SH": _frame()}, {})
    ff = _snap_dir(tmp_path, ref) / "frames" / "000.json"
    payload = json.loads(ff.read_text(encoding="utf-8"))
    payload["columns"][3]["values"][5] = 123.0     # close 是第 4 列
    ff.write_text(json.dumps(payload), encoding="utf-8")
    with pytest.raises(SnapshotError):
        read_inputs(tmp_path, ref)


def test_missing_frame_is_rejected(tmp_path):
    ref = freeze_inputs(tmp_path, {"600519.SH": _frame()}, {})
    (_snap_dir(tmp_path, ref) / "frames" / "000.json").unlink()
    with pytest.raises(SnapshotError):
        read_inputs(tmp_path, ref)


def test_tampered_manifest_is_rejected(tmp_path):
    ref = freeze_inputs(tmp_path, {"600519.SH": _frame()}, {})
    mp = _snap_dir(tmp_path, ref) / "manifest.json"
    mp.write_bytes(mp.read_bytes() + b" ")
    with pytest.raises(SnapshotError):
        read_inputs(tmp_path, ref)


# ── 路径纪律:manifest 里的文件名只能指向快照目录内部 ──

UNSAFE_FILES = [
    "../evil.json",
    "frames/sub/evil.json",
    "/etc/passwd",
    "frames\\..\\evil.json",
    "frames//000.json",
    "frames/./000.json",
    "",
]


@pytest.mark.parametrize("bad", UNSAFE_FILES)
def test_unsafe_manifest_paths_are_rejected(tmp_path, bad):
    ref = freeze_inputs(tmp_path, {"600519.SH": _frame()}, {})
    tampered = _rewrite_manifest(tmp_path, ref, lambda m: m["frames"][0].__setitem__("file", bad))
    with pytest.raises(SnapshotError):
        read_inputs(tmp_path, tampered)


def test_unsafe_snapshot_id_is_rejected(tmp_path):
    ref = freeze_inputs(tmp_path, {"600519.SH": _frame()}, {})
    for bad in ("../x", "snap-ZZZZ", "snap-" + "a" * 15, "snap-" + "A" * 16):
        with pytest.raises(SnapshotError):
            read_manifest(tmp_path, replace(ref, snapshot_id=bad))


def test_schema_version_mismatch_is_rejected(tmp_path):
    ref = freeze_inputs(tmp_path, {"600519.SH": _frame()}, {})
    tampered = _rewrite_manifest(tmp_path, ref, lambda m: m.__setitem__("schema_version", SCHEMA_VERSION + 1))
    with pytest.raises(SnapshotError, match="版本"):
        read_inputs(tmp_path, tampered)


def test_ref_from_dict_validates():
    r = SnapshotRef(schema_version=SCHEMA_VERSION, snapshot_id="snap-" + "a" * 16,
                    manifest_sha256="b" * 64)
    assert SnapshotRef.from_dict(r.to_dict()) == r
    bad_refs = [
        {},
        {"schema_version": SCHEMA_VERSION},
        {"schema_version": SCHEMA_VERSION + 1, "snapshot_id": r.snapshot_id, "manifest_sha256": r.manifest_sha256},
        {"schema_version": SCHEMA_VERSION, "snapshot_id": "nope", "manifest_sha256": r.manifest_sha256},
        {"schema_version": SCHEMA_VERSION, "snapshot_id": r.snapshot_id, "manifest_sha256": "zz"},
    ]
    for bad in bad_refs:
        with pytest.raises(SnapshotError):
            SnapshotRef.from_dict(bad)


# ── 未发布的临时目录不被识别 ──

def test_unpublished_tmp_dirs_are_ignored(tmp_path):
    ref = freeze_inputs(tmp_path, {"600519.SH": _frame()}, {})
    snapshots = tmp_path / "snapshots"
    # 本次冻结发布后不留自己的 .tmp-*
    assert [p for p in snapshots.iterdir() if p.name.startswith(".tmp-")] == []
    stray = snapshots / ".tmp-stray"
    stray.mkdir()
    (stray / "manifest.json").write_text("{}", encoding="utf-8")
    got = read_inputs(tmp_path, ref)
    assert set(got) == {"600519.SH"}
    assert stray.is_dir()      # 读取不动别人的临时目录


# ── 离线 SnapshotLoader ──

def test_snapshot_loader_serves_frozen_frames_and_records_failures():
    f1, f2 = _frame(), _frame(close0=20.0)
    loader = SnapshotLoader(
        {"600519.SH": f1, "INDEX:sh000300": f2},
        provenance={"600519.SH": _prov()},
        benchmark_provenance={"INDEX:sh000300": _prov("INDEX:sh000300", "tx_kline")},
    )
    assert loader.name == "snapshot"
    out = loader.fetch(["600519.SH", "999999.SH"], "2021-01-01", "2021-06-30")
    assert set(out) == {"600519.SH"}
    assert "999999.SH" in loader.failures
    # 发出去的是副本:改它不伤快照
    out["600519.SH"].loc[out["600519.SH"].index[0], "close"] = 999.0
    assert loader.fetch(["600519.SH"], "2021-01-01", "2021-06-30")["600519.SH"].iloc[0]["close"] == 10.0
    # 指数对照也走同一份快照
    bench = loader.fetch(["INDEX:sh000300"], "2021-01-01", "2021-06-30")
    assert set(bench) == {"INDEX:sh000300"}
    # provenance 原样恢复
    assert loader.provenance["600519.SH"].endpoint == "bs_kline_qfq"
    assert loader.benchmark_provenance["INDEX:sh000300"].endpoint == "tx_kline"
    # cached_frame 供重放时冻结基准用
    assert loader.cached_frame("600519.SH", "2021-01-01", "2021-06-30") is not None
    assert loader.cached_frame("999999.SH", "2021-01-01", "2021-06-30") is None
    # 分钟线照样拒:这一版只做日线
    with pytest.raises(LoaderError):
        loader.fetch(["600519.SH"], "2021-01-01", "2021-06-30", interval="5m")


# ── 指纹 ──

def test_engine_fingerprint_is_stable_hex():
    from backtest.engines.china_a import ChinaAEngine
    a = engine_fingerprint(ChinaAEngine)
    b = engine_fingerprint(ChinaAEngine)
    assert a == b and len(a) == 64
    int(a, 16)


def test_strategy_fingerprint_is_stable_and_class_specific():
    from backtest.strategies import BuyAndHold, MaCross
    assert strategy_fingerprint(MaCross) == strategy_fingerprint(MaCross)
    assert strategy_fingerprint(MaCross) != strategy_fingerprint(BuyAndHold)
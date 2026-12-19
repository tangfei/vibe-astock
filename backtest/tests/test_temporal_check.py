"""时间一致性诊断(Task 4)—— 截点后的数据被扰动 / 截断时,截点及之前的信号变不变?

日线回测的经典病是未来函数(``shift(-1)``、整段分位数回头用):回测好看,实盘一分钱赚不到。
诊断对**已验证快照的输入副本**做受控实验:

- 人工 ``shift(-1)`` 的策略 → ``changed``(扰动与截断两种副本都要能抓到);
- 纯历史滚动策略 → ``no_difference_sampled``(预热期的空值对空值也算相等);
- 单日数据 → ``insufficient``(截点后没有可删 / 可扰动数据);
- 重算抛异常 → ``error``;取消 → ``cancelled``;
- 非确定性基线 → ``insufficient`` + reason,不能武断称未来依赖;
- 执行器没给回调、快照解析不出内置策略 → ``unsupported``;
- 所有变体跑完后,原输入与快照文件哈希不变 —— 诊断只碰副本。

诊断不执行用户上传的任意 Python:``recompute`` 是执行器给的回调(内置策略 ``generate``
或调用方自己的纯函数),模块只调用它。
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from typing import Any, Callable, Mapping

import numpy as np
import pandas as pd
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from backtest.run_card import (  # noqa: E402
    patch_reproducibility,
    patch_temporal_diagnostic,
    write_run_card,
)
from backtest.temporal_check import (  # noqa: E402
    TEMPORAL_STATUSES,
    TemporalCheckResult,
    check_temporal_consistency,
)
from backtest.input_snapshot import freeze_inputs  # noqa: E402
from backtest.tests.test_cli_replay import _RUN_REQ, _cli_subprocess  # noqa: E402
from backtest.validation import run_temporal_diagnostic  # noqa: E402


# ── 合成输入与重算回调 ──

def _frames(n=60, codes=("600519.SH",)) -> dict[str, pd.DataFrame]:
    """单调递增 + 小振幅摆动:最大值固定在最后一根,扰动 / 截断的效果可预期。"""
    idx = pd.date_range("2021-01-04", periods=n, freq="B", name="date").astype("datetime64[ns]")
    base = np.linspace(10.0, 16.0, n) + 0.05 * np.sin(np.arange(n) / 5.0)
    out: dict[str, pd.DataFrame] = {}
    for code in codes:
        out[code] = pd.DataFrame({
            "open": base, "high": base + 0.5, "low": base - 0.5, "close": base,
            "volume": np.arange(n, dtype=float) * 100.0,
            "raw_open": base, "raw_pre_close": base,
        }, index=idx)
    return out


def _peek(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
    """🔴 未来函数:信号用了下一根收盘价 —— 诊断必须抓到。"""
    return {c: df["close"].shift(-1) / df["close"] for c, df in data_map.items()}


def _rolling(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
    """纯历史滚动:只看截点及之前的行 —— 不该报差异。"""
    out: dict[str, pd.Series] = {}
    for c, df in data_map.items():
        fast = df["close"].rolling(5, min_periods=5).mean()
        slow = df["close"].rolling(20, min_periods=20).mean()
        out[c] = (fast > slow).astype(float)
    return out


def _max_window(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
    """整段最大值回头用 —— 未来函数,且截点后每一天的信号都变(样本封顶用)。"""
    return {c: df["close"] / df["close"].max() for c, df in data_map.items()}


def _flaky() -> Callable[[Mapping[str, pd.DataFrame]], Mapping[str, pd.Series]]:
    """非确定性重算:每次调用乘一个递增因子 —— 基线两次复算对不上。"""
    state = {"calls": 0}

    def rec(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
        state["calls"] += 1
        factor = 1.0 + 1e-3 * state["calls"]
        return {c: s * factor for c, s in _rolling(data_map).items()}

    return rec


def _hash_frames(frames: Mapping[str, pd.DataFrame]) -> str:
    h = hashlib.sha256()
    for code in sorted(frames):
        h.update(code.encode("utf-8"))
        h.update(frames[code].to_csv().encode("utf-8"))
    return h.hexdigest()


def _dates(frames: Mapping[str, pd.DataFrame], code="600519.SH") -> list[pd.Timestamp]:
    return list(frames[code].index)


# ── 核心:check_temporal_consistency ──

@pytest.mark.parametrize("kind", ["empty", "missing_row", "extra_row", "missing_nan", "missing_code"])
def test_historical_signal_presence_changes_are_detected(kind):
    frames = _frames(n=6)
    def rec(data):
        s = data["600519.SH"]["close"].copy()
        if kind == "missing_nan":
            s.iloc[0] = np.nan
        if len(s) < 6:
            if kind == "missing_code":
                return {}
            if kind == "empty":
                s = s.iloc[:0]
            elif kind in ("missing_row", "missing_nan"):
                s = s.iloc[1:]
            elif kind == "extra_row":
                s.loc[s.index[0] - pd.Timedelta(days=1)] = np.nan
        return {"600519.SH": s}
    result = check_temporal_consistency(frames, rec, variant_mode="truncate")
    assert result.status == "changed"
    assert result.difference_count > 0


def test_both_modes_detect_length_only_dependence_and_record_each_result():
    def rec(data):
        return {c: pd.Series(float(len(df)), index=df.index) for c, df in data.items()}
    result = check_temporal_consistency(_frames(n=6), rec, variant_mode="both")
    assert result.status == "changed"
    checks = result.to_dict()["mode_results"]
    assert [(r["mode"], r["status"]) for r in checks] == [
        ("perturb", "no_difference_sampled"), ("truncate", "changed")]


def test_both_modes_do_not_hide_truncation_error():
    def rec(data):
        if len(next(iter(data.values()))) < 6:
            raise ValueError("truncated input unsupported")
        return _rolling(data)
    result = check_temporal_consistency(_frames(n=6), rec, variant_mode="both")
    assert result.status == "error"
    assert result.to_dict()["mode_results"][1]["status"] == "error"

def test_shift_neg1_reports_changed():
    result = check_temporal_consistency(_frames(), _peek)
    assert result.status == "changed"
    assert result.difference_count >= 1
    assert 1 <= len(result.samples) <= 5
    assert result.cutoffs
    assert "未来" in result.reason or "截点后" in result.reason


def test_truncate_mode_also_detects_future_use():
    result = check_temporal_consistency(_frames(), _peek, variant_mode="truncate")
    assert result.status == "changed"
    assert result.difference_count >= 1


def test_pure_history_rolling_has_no_difference():
    result = check_temporal_consistency(_frames(), _rolling)
    assert result.status == "no_difference_sampled"
    assert result.difference_count == 0
    assert len(result.cutoffs) == 3
    assert result.samples == ()


def test_null_equals_null_counts_as_no_difference():
    """预热期的 NaN 对 NaN 必须算相等 —— 否则纯历史策略会误报 changed。"""
    def all_nan(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
        return {c: pd.Series(np.nan, index=df.index) for c, df in data_map.items()}

    result = check_temporal_consistency(_frames(), all_nan)
    assert result.status == "no_difference_sampled"


def test_single_day_is_insufficient():
    result = check_temporal_consistency(_frames(n=1), _rolling)
    assert result.status == "insufficient"
    assert "截点" in result.reason


def test_recompute_exception_is_error():
    def boom(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
        raise ValueError("boom")

    result = check_temporal_consistency(_frames(), boom)
    assert result.status == "error"
    assert "ValueError" in result.reason and "boom" in result.reason


def test_variant_recompute_exception_is_error():
    state = {"calls": 0}

    def rec(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
        state["calls"] += 1
        if state["calls"] > 2:  # 基线探针(两次)之后,变体重算炸
            raise RuntimeError("变体上炸了")
        return _rolling(data_map)

    result = check_temporal_consistency(_frames(), rec)
    assert result.status == "error"
    assert "变体上炸了" in result.reason


def test_cancelled_before_start():
    result = check_temporal_consistency(_frames(), _rolling, cancelled=lambda: True)
    assert result.status == "cancelled"


def test_cancelled_midway():
    calls = {"n": 0}

    def cancelled() -> bool:
        calls["n"] += 1
        return calls["n"] > 1  # 开工时放行,第一个截点前取消

    result = check_temporal_consistency(_frames(), _rolling, cancelled=cancelled)
    assert result.status == "cancelled"


def test_cancelled_callable_raising_is_error():
    def boom_cancelled() -> bool:
        raise KeyboardInterrupt("停")

    result = check_temporal_consistency(_frames(), _rolling, cancelled=boom_cancelled)
    assert result.status == "error"


def test_nondeterministic_baseline_gives_reason_not_future_claim():
    result = check_temporal_consistency(_frames(), _flaky())
    assert result.status == "insufficient"
    assert "非确定" in result.reason
    # 🔴 基线本身不可复算时,差异归因不了 —— 不能武断称未来依赖
    assert "未来" not in result.reason


def test_no_recompute_is_unsupported():
    result = check_temporal_consistency(_frames(), None)
    assert result.status == "unsupported"
    assert "回调" in result.reason


def test_empty_inputs_is_unsupported():
    result = check_temporal_consistency({}, _rolling)
    assert result.status == "unsupported"


def test_unknown_variant_mode_is_error():
    result = check_temporal_consistency(_frames(), _rolling, variant_mode="shuffle")
    assert result.status == "error"


def test_cutoff_selection_is_first_middle_last():
    frames = _frames()
    dates = _dates(frames)
    result = check_temporal_consistency(frames, _rolling)
    # 60 个交易日 → 59 个有效候选(末日后没有可扰动数据)→ 首、中、末
    assert result.cutoffs == (dates[0].isoformat(), dates[29].isoformat(), dates[58].isoformat())


def test_explicit_cutoffs_filtered_to_valid_trading_days():
    frames = _frames()
    dates = _dates(frames)
    picks = [dates[5], dates[20], dates[40], dates[50], dates[59]]  # 末位无效:后面没数据
    result = check_temporal_consistency(frames, _rolling, cutoffs=picks)
    assert result.status == "no_difference_sampled"
    # 4 个有效候选 → 首、中(v[2])、末
    assert result.cutoffs == (dates[5].isoformat(), dates[40].isoformat(), dates[50].isoformat())


def test_non_trading_cutoff_ignored():
    frames = _frames()
    dates = _dates(frames)
    saturday = pd.Timestamp("2021-01-09")  # freq="B" 的索引里没有周六
    assert saturday not in set(dates)
    result = check_temporal_consistency(frames, _rolling, cutoffs=[dates[5], saturday, dates[20]])
    assert result.status == "no_difference_sampled"
    assert result.cutoffs == (dates[5].isoformat(), dates[20].isoformat())


def test_all_cutoffs_invalid_is_insufficient():
    frames = _frames()
    dates = _dates(frames)
    result = check_temporal_consistency(frames, _rolling, cutoffs=[dates[-1]])
    assert result.status == "insufficient"


def test_string_cutoffs_coerced():
    frames = _frames()
    dates = _dates(frames)
    result = check_temporal_consistency(frames, _rolling, cutoffs=[dates[10].date().isoformat()])
    assert result.status == "no_difference_sampled"
    assert result.cutoffs == (dates[10].isoformat(),)


def test_garbage_cutoff_is_error():
    result = check_temporal_consistency(_frames(), _rolling, cutoffs=["not-a-date"])
    assert result.status == "error"
    assert "截点" in result.reason


def test_samples_bounded_and_json_safe():
    frames = _frames()
    dates = _dates(frames)
    # 整段最大值回头用:截点后扰动 → 截点前每一天信号都变 → 样本必须封顶在 5 条
    result = check_temporal_consistency(frames, _max_window, cutoffs=[dates[40]])
    assert result.status == "changed"
    assert result.difference_count > 5
    assert len(result.samples) == 5
    assert set(result.samples[0]) >= {"code", "date", "baseline", "variant"}
    blob = json.dumps(result.to_dict(), ensure_ascii=False)
    assert "600519.SH" in blob


def test_variant_missing_code_counts_as_difference():
    frames = _frames(codes=("600519.SH", "000001.SZ"))

    def drop_on_truncated_tail(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
        """只在**看到截断副本**时少给一个信号:截断把末根收盘价从 ~15.97 砍到截点当天,
        用「末根收盘价 < 15」当触发器 —— 基线触发不了,截断变体一定触发。"""
        out = _rolling(data_map)
        if max(df["close"].iloc[-1] for df in data_map.values()) < 15.0:
            out.pop("000001.SZ", None)  # 少给信号:按差异计,不是静默跳过
        return out

    result = check_temporal_consistency(frames, drop_on_truncated_tail, variant_mode="truncate")
    assert result.status == "changed"
    assert any(s["code"] == "000001.SZ" for s in result.samples)
    assert result.samples[0]["variant"] is None  # 信号消失 → 样本里是空值,不是 0


def test_inputs_untouched_after_all_variants():
    frames = _frames()
    before = _hash_frames(frames)
    r1 = check_temporal_consistency(frames, _peek)
    r2 = check_temporal_consistency(frames, _peek, variant_mode="truncate")
    r3 = check_temporal_consistency(frames, _rolling)
    assert (r1.status, r2.status, r3.status) == ("changed", "changed", "no_difference_sampled")
    # 🔴 诊断只碰副本:扰动 / 截断 / 确认复算跑完,原输入一个字节都没变
    assert _hash_frames(frames) == before


def test_result_to_dict_and_status_enum():
    result = check_temporal_consistency(_frames(), _peek)
    d = result.to_dict()
    assert set(d) == {"status", "cutoffs", "difference_count", "samples", "reason"}
    assert d["status"] in TEMPORAL_STATUSES
    assert isinstance(d["cutoffs"], list) and isinstance(d["samples"], list)
    json.dumps(d, ensure_ascii=False)


# ── run_card:可选诊断字段 ──

def test_patch_temporal_diagnostic_updates_card_and_md(tmp_path):
    run_dir = tmp_path / "run"
    write_run_card(run_dir, {"strategy": "buy_and_hold"}, {"total_return": 0.0})
    result = check_temporal_consistency(_frames(), _peek)
    card = patch_temporal_diagnostic(run_dir, result)
    assert card is not None
    tc = card["temporal_consistency"]
    assert tc["status"] == "changed"
    assert tc["difference_count"] >= 1
    assert isinstance(tc["cutoffs"], list)
    md = (run_dir / "run_card.md").read_text(encoding="utf-8")
    assert "## Temporal Consistency" in md
    assert "changed" in md


def test_patch_temporal_diagnostic_accepts_mapping(tmp_path):
    run_dir = tmp_path / "run"
    write_run_card(run_dir, {}, {})
    payload = TemporalCheckResult("insufficient", reason="样本不足").to_dict()
    card = patch_temporal_diagnostic(run_dir, payload)
    assert card is not None
    assert card["temporal_consistency"]["status"] == "insufficient"


def test_patch_temporal_diagnostic_without_card_returns_none(tmp_path):
    missing = tmp_path / "nope"
    assert patch_temporal_diagnostic(missing, TemporalCheckResult("error")) is None
    assert not missing.exists()  # 没有卡就不造一份


# ── validation:从冻结运行目录出发的编排 ──

def _frozen_run(tmp_path, *, strategy_key="buy_and_hold", strategy_params=None,
                frames=None, tamper=False):
    frames = frames if frames is not None else _frames()
    run_dir = tmp_path / "run"
    write_run_card(run_dir, {"strategy": strategy_key}, {"total_return": 0.0})
    ref = freeze_inputs(run_dir, frames, {
        "strategy_key": strategy_key,
        "strategy_params": strategy_params or {},
        "strategy_class": "Fake",
    })
    patch_reproducibility(run_dir, input_snapshot=ref.to_dict())
    if tamper:
        frame_file = run_dir / "snapshots" / ref.snapshot_id / "frames" / "000.json"
        frame_file.write_bytes(frame_file.read_bytes() + b" ")
    return run_dir, ref


def test_diagnostic_from_frozen_run_uses_builtin(tmp_path):
    run_dir, _ = _frozen_run(tmp_path)
    result = run_temporal_diagnostic(run_dir)  # 没给回调 → 从 manifest 元数据解析内置策略
    assert result.status == "no_difference_sampled"
    card = json.loads((run_dir / "run_card.json").read_text(encoding="utf-8"))
    assert card["temporal_consistency"]["status"] == "no_difference_sampled"
    md = (run_dir / "run_card.md").read_text(encoding="utf-8")
    assert "## Temporal Consistency" in md
    assert "no_difference_sampled" in md


def test_diagnostic_explicit_recompute_wins(tmp_path):
    run_dir, _ = _frozen_run(tmp_path)
    result = run_temporal_diagnostic(run_dir, recompute=_peek)
    assert result.status == "changed"


def test_diagnostic_unknown_strategy_is_unsupported(tmp_path):
    run_dir, _ = _frozen_run(tmp_path, strategy_key="custom_thing")
    result = run_temporal_diagnostic(run_dir)
    assert result.status == "unsupported"
    assert "回调" in result.reason or "内置" in result.reason


def test_diagnostic_no_card_is_unsupported(tmp_path):
    result = run_temporal_diagnostic(tmp_path / "ghost")
    assert result.status == "unsupported"
    assert not (tmp_path / "ghost").exists()


def test_diagnostic_no_snapshot_is_unsupported(tmp_path):
    run_dir = tmp_path / "run"
    write_run_card(run_dir, {}, {})
    result = run_temporal_diagnostic(run_dir)
    assert result.status == "unsupported"
    assert "冻结" in result.reason


def test_diagnostic_tampered_snapshot_is_error(tmp_path):
    run_dir, _ = _frozen_run(tmp_path, tamper=True)
    result = run_temporal_diagnostic(run_dir)
    assert result.status == "error"
    assert "快照" in result.reason


def test_diagnostic_excludes_benchmark_frames(tmp_path):
    frames = _frames()
    frames["INDEX:sh000300"] = frames["600519.SH"].copy()
    run_dir, _ = _frozen_run(tmp_path, frames=frames)
    seen: list[list[str]] = []

    def rec(data_map: Mapping[str, pd.DataFrame]) -> dict[str, pd.Series]:
        seen.append(sorted(data_map))
        return _rolling(data_map)

    result = run_temporal_diagnostic(run_dir, recompute=rec)
    assert result.status == "no_difference_sampled"
    assert seen and all("INDEX:sh000300" not in keys for keys in seen)


def test_diagnostic_leaves_snapshot_untouched(tmp_path):
    run_dir, ref = _frozen_run(tmp_path)
    snap = run_dir / "snapshots" / ref.snapshot_id

    def hashes() -> dict[str, str]:
        return {p.relative_to(snap).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                for p in sorted(snap.rglob("*")) if p.is_file()}

    before = hashes()
    run_temporal_diagnostic(run_dir, recompute=_peek)
    assert hashes() == before
    dirs = [p.name for p in (run_dir / "snapshots").iterdir() if p.is_dir()]
    assert dirs == [ref.snapshot_id]  # 没有散落的 .tmp- 目录


# ── CLI:temporal_check 开关(真实子进程) ──

def test_cli_run_temporal_check(tmp_path):
    root = tmp_path / "root"
    out = _cli_subprocess({**_RUN_REQ, "temporal_check": True}, root=root)
    assert out["ok"] is True
    tc = out["result"]["temporal_consistency"]
    assert tc["status"] == "no_difference_sampled"
    card_path = root / "backtest-runs" / out["run_id"] / "run_card.json"
    card = json.loads(card_path.read_text(encoding="utf-8"))
    assert card["temporal_consistency"]["status"] == "no_difference_sampled"


def test_cli_replay_temporal_check(tmp_path):
    root = tmp_path / "root"
    run_out = _cli_subprocess(_RUN_REQ, root=root)
    assert run_out["ok"] is True
    replay = _cli_subprocess({"action": "replay", "run_id": run_out["run_id"],
                              "temporal_check": True}, root=root, fetch_boom=True)
    assert replay["ok"] is True
    assert replay["parent_run_id"] == run_out["run_id"]
    assert replay["result"]["temporal_consistency"]["status"] == "no_difference_sampled"

"""Result 的呈现纪律 —— 报告里每一句都得对得上事实。"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pandas as pd
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from backtest.gate import plan_backtest  # noqa: E402
from backtest.loader import SymbolProvenance  # noqa: E402
from backtest.run import Result, run  # noqa: E402
from backtest.cli import _result_view  # noqa: E402

PLAN = plan_backtest(codes=["600519.SH"], start="2021-01-01", end="2025-12-31", style="long")
BASE = dict(total_return=0.1, annual_return=0.02, max_drawdown=-0.3, sharpe=0.5,
            calmar=0.1, sortino=0.4, trade_count=3, win_rate=0.66, profit_loss_ratio=1.2)


def test_no_loss_ratios_are_unavailable_not_zero():
    from types import SimpleNamespace
    from backtest.metrics import win_rate_and_stats
    for pnls in ([], [100], [0], [100, 0]):
        stats = win_rate_and_stats([SimpleNamespace(pnl=p, holding_bars=2) for p in pnls])
        assert stats["profit_loss_ratio"] is None
        assert stats["profit_factor"] is None
    mixed = win_rate_and_stats([SimpleNamespace(pnl=p, holding_bars=2) for p in [100, -50]])
    assert mixed["profit_loss_ratio"] == 2
    assert mixed["profit_factor"] == 2


def make(metrics=None, missing=None, prov=None) -> Result:
    return Result(metrics={**BASE, **(metrics or {})}, plan=PLAN, strategy="测试策略",
                  provenance=prov or {}, limits=list(PLAN.limits), notes=list(PLAN.notes),
                  run_dir=Path("/tmp"), missing=missing or {})


def test_limits_always_appear_in_the_summary():
    """限制不是附注，是结果的一部分 —— 回测最容易被误读的不是数字算错，
    而是读的人不知道它在什么约束下算出来的。"""
    text = make().summary()
    for line in PLAN.limits:
        assert line in text


def test_self_benchmark_is_labelled_as_such():
    """`benchmark_return` 在没配指数时是**等权买入持有这几只标的本身**。
    名字叫 benchmark，不说清楚就会被当成沪深300 / 标普 —— 那是完全不同的结论。"""
    text = make({"benchmark_return": -0.24}).summary()
    assert "-24.00%" in text and "不是指数" in text


def test_agent_result_forces_self_benchmark_and_cash_drag_disclosures():
    view = _result_view(make({"benchmark_return": -0.24, "total_turnover": 0.874}))
    lines = view["required_disclosures"]
    assert any("不是独立外部基准" in line for line in lines)
    assert any("总换手率为 0.874" in line and "未投入现金" in line for line in lines)


def test_agent_result_preserves_execution_fees_and_currency():
    view = _result_view(make({"execution_fees": 123.456, "fill_count": 4}))
    assert view["metrics"]["execution_fees"] == 123.456
    assert view["metrics"]["fill_count"] == 4
    assert view["plan"]["currency"] == "CNY"
    assert any("平仓记录" in line and "fill_count" in line for line in view["required_disclosures"])
    assert any("滑点" in line and "execution_fees" in line for line in view["required_disclosures"])
    assert any("滑点通过引擎成交价格模型反映在净值中" in line for line in view["required_disclosures"])


def test_legacy_result_does_not_invent_zero_execution_fees():
    view = _result_view(make())
    assert "execution_fees" not in view["metrics"]
    assert "fill_count" not in view["metrics"]


def test_external_benchmark_and_full_turnover_do_not_claim_those_limitations():
    view = _result_view(make({"benchmark_return": -0.1, "benchmark_ticker": "000300.SH", "total_turnover": 1.2}))
    assert not any("不是独立外部基准" in n or "未投入现金" in n for n in view["required_disclosures"])
    assert any("前复权" in n and "不单独记现金分红" in n and "重述" in n for n in view["required_disclosures"])


def test_runtime_notes_reach_required_disclosures_without_truncation():
    r = make()
    note = "以下标的自身历史不足：" + "300308.SZ 仅 400 根；" * 40
    r.notes.extend([note, note])
    view = _result_view(r)
    assert view["required_disclosures"].count(note) == 1
    assert all(n not in view["required_disclosures"] for n in PLAN.notes if "不单独记现金分红" not in n)
    assert view["plan"]["notes"] == PLAN.notes


@pytest.mark.parametrize("code", ["AAPL", "00700.HK"])
def test_yahoo_price_basis_is_forced_even_without_runtime_notes(code):
    result = make()
    result.plan = plan_backtest(codes=[code], start="2021-01-01", end="2025-12-31", style="long")
    result.notes = []
    disclosures = _result_view(result)["required_disclosures"]
    assert any("indicators.quote" in n and "adjclose" in n and "不单独记现金分红" in n and "重述" in n for n in disclosures)


def test_real_run_thin_history_reaches_tool_result(tmp_path, monkeypatch):
    import backtest.run as RUN

    frames = _frames(600, ("600519.SH",))
    frames.update(_frames(400, ("300308.SZ",)))

    class FakeLoader:
        failures, provenance = {}, {}
        def __init__(self, *args, **kwargs): pass
        def fetch(self, *args, **kwargs): return frames

    monkeypatch.setattr(RUN, "VibeLoader", FakeLoader)
    plan = plan_backtest(codes=list(frames), start="2021-01-01", end="2025-12-31", style="long")
    result = RUN.run(plan, _Flat(), run_dir=tmp_path)
    notes = _result_view(result)["required_disclosures"]
    assert any("300308.SZ" in n and "400 根" in n and "仍参与" in n for n in notes)


def test_real_index_benchmark_is_named():
    text = make({"benchmark_return": -0.1, "benchmark_ticker": "000300.SH"}).summary()
    assert "000300.SH" in text and "不是指数" not in text


def test_no_benchmark_line_when_absent():
    assert "对照" not in make().summary()


def test_missing_symbols_are_reported():
    """取不到的票要说出来 —— 引擎只是把它们漏掉，结果照样算得出来，
    读的人会以为三只都在里面。"""
    text = make(missing={"300308.SZ": "区间内一根 bar 都没有"}).summary()
    assert "300308.SZ" in text and "未参与回测" in text


def test_provenance_is_shown():
    p = SymbolProvenance(code="600519.SH", market="a_share", endpoint="bs_kline_qfq",
                         rows=969, first_bar="2022-01-04", last_bar="2025-12-31",
                         halted_bars=2, note="停牌 / 无成交 2 根已剔除")
    text = make(prov={"600519.SH": p}).summary()
    assert "bs_kline_qfq" in text and "969 根" in text and "停牌" in text


def test_run_refuses_a_refusal():
    """调用方本该先看闸口的结论；把 Refusal 传进来要立刻炸，不能当成没事跑。"""
    bad = plan_backtest(codes=["600519.SH", "AAPL"], start="2021-01-01", end="2025-12-31", style="long")
    with pytest.raises(ValueError, match="闸口拒绝"):
        run(bad, object())


def test_missing_only_counts_symbols_the_user_asked_for():
    """同一个 loader 实例还会被 benchmark 那条路用到（base.py 一起传过去）。
    不过滤的话，基准取数失败会被写成「你的某只标的没参与回测」。"""
    import backtest.run as RUN

    class FakeLoader:
        failures = {"600519.SH": "真失败", "SPY": "基准没取到"}
        provenance = {"600519.SH": SymbolProvenance(code="600519.SH", market="a_share",
                                                    endpoint="x", rows=1),
                      "SPY": SymbolProvenance(code="SPY", market="us_equity", endpoint="y", rows=1)}
        def __init__(self, *a, **k): pass

    class FakeEngine:
        def __init__(self, cfg): pass
        def run_backtest(self, **kw): return dict(BASE)

    RUN.VibeLoader = FakeLoader
    RUN.ENGINES = {**RUN.ENGINES, "ChinaAEngine": FakeEngine}
    try:
        r = run(PLAN, object())
    finally:
        import importlib
        importlib.reload(RUN)
    assert set(r.missing) == {"600519.SH"}, "基准的失败不该算成用户标的的失败"
    assert set(r.provenance) == {"600519.SH"}


# ── 运行期守卫（Codex 审计 r2 指出的两条 P1）──

def _guard(codes=("600519.SH",), style="long", allow_short=False, inner=None):
    from backtest.run import _Guarded
    plan = plan_backtest(codes=list(codes), start="2021-01-01", end="2025-12-31",
                         style=style, allow_short=allow_short)
    return _Guarded(inner or _Flat(), plan)


class _Flat:
    name = "全仓不动"
    def generate(self, dm):
        return {c: pd.Series(1.0, index=df.index) for c, df in dm.items()}


class _Shorting:
    name = "会做空的策略"
    def generate(self, dm):
        return {c: pd.Series(-1.0, index=df.index) for c, df in dm.items()}


def _frames(n, codes=("600519.SH",)):
    idx = pd.date_range("2021-01-04", periods=n, freq="B").astype("datetime64[ns]")
    return {c: pd.DataFrame({"open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 1.0},
                            index=idx) for c in codes}


def test_guard_refuses_when_actual_bars_fall_short():
    """闸口按日历估算放行，实际数据可能远少于估算（次新股 / 长期停牌）。
    这时报告仍会写着「长线」，而它跑在几十根 bar 上。"""
    from backtest.run import BacktestNotValid
    with pytest.raises(BacktestNotValid, match="480"):
        _guard().generate(_frames(40))


def test_guard_passes_when_bars_suffice():
    assert _guard().generate(_frames(600))


def test_guard_flags_any_symbol_below_the_style_minimum():
    """判据与整体用**同一个门槛**（长线 480 根）。

    ⚠️ 第一版写的是「不足最长的一半才提示」——那是自己发明的门槛，留了洞：
       A 600 根、B 400 根时，整体过关、B 也够不上一半线，于是 B 带着不足的历史
       参与回测而报告一个字都不说。这条测的就是那个洞。
    """
    g = _guard(codes=("600519.SH", "300308.SZ"))
    dm = _frames(600, ("600519.SH",))
    dm.update(_frames(400, ("300308.SZ",)))     # 400 > 600 的一半，但 < 480
    g.generate(dm)
    assert "300308.SZ" in g.note and "400 根" in g.note
    assert "600519.SH" not in g.note, "够数的那只不该被点名"


def test_guard_says_nothing_when_every_symbol_has_enough():
    g = _guard(codes=("600519.SH", "300308.SZ"))
    dm = _frames(600, ("600519.SH",)); dm.update(_frames(520, ("300308.SZ",)))
    g.generate(dm)
    assert g.note == ""


def test_guard_aborts_on_short_signals_in_a_no_short_market():
    """引擎会把做空单**静默拒掉**，报告描述的就成了另一个策略。"""
    from backtest.run import BacktestNotValid
    with pytest.raises(BacktestNotValid, match="做空"):
        _guard(inner=_Shorting()).generate(_frames(600))


def test_guard_allows_shorts_where_the_market_allows_them():
    """对照组：美股允许做空，同样的策略必须放行 ——
    否则「拦住了」这个结论证明不了是市场规则在起作用。"""
    assert _guard(codes=("AAPL",), allow_short=True, inner=_Shorting()).generate(_frames(600, ("AAPL",)))


def test_guard_refuses_an_empty_data_map():
    from backtest.run import BacktestNotValid
    with pytest.raises(BacktestNotValid, match="一只标的的数据都没取到"):
        _guard().generate({})


def test_short_check_keyed_on_market_not_on_the_callers_declaration():
    """判据只看市场。

    ⛔ 带上 `and not allow_short` 会留洞：手搓 Plan 绕过闸口时，
       (A股 + allow_short=True) 会跳过检查、做空单被引擎静默拒掉。
    ⛔ 改成 `or` 又会误杀「美股 + 调用方没声明」—— 美股本来就能做空，没有静默丢弃。
    """
    import dataclasses
    from backtest.run import BacktestNotValid, _Guarded
    p = plan_backtest(codes=["600519.SH"], start="2021-01-01", end="2025-12-31", style="long")
    forged = dataclasses.replace(p, allow_short=True)      # 手搓出闸口不会产出的组合
    with pytest.raises(BacktestNotValid, match="做空"):
        _Guarded(_Shorting(), forged).generate(_frames(600))
    # 对照：美股 + 没声明做空，必须放行
    us = plan_backtest(codes=["AAPL"], start="2021-01-01", end="2025-12-31", style="long")
    assert _Guarded(_Shorting(), us).generate(_frames(600, ("AAPL",)))


def test_failed_index_benchmark_is_surfaced_in_notes():
    """日志在服务端 / 界面里对用户不可见 —— 基准没接上必须进结果本身，
    否则报告只是少一行，看起来仍然完整。"""
    import backtest.run as RUN

    class FakeLoader:
        failures, provenance = {}, {}
        def __init__(self, *a, **k): pass

    class FakeEngine:
        def __init__(self, cfg): pass
        def run_backtest(self, **kw): return {**BASE, "benchmark_return": -0.2}   # 没有 benchmark_ticker

    RUN.VibeLoader, RUN.ENGINES = FakeLoader, {**RUN.ENGINES, "ChinaAEngine": FakeEngine}
    base_to_config = type(PLAN).to_config
    try:
        # Plan 是 frozen 的（不可变），只能在类上替换
        type(PLAN).to_config = lambda self: {**base_to_config(self), "benchmark": "000300.SH"}
        r = RUN.run(PLAN, _Flat())
    finally:
        type(PLAN).to_config = base_to_config
        import importlib; importlib.reload(RUN)
    assert any("000300.SH" in n and "没有取到" in n for n in r.notes)


def test_note_does_not_promise_a_comparison_that_will_not_render():
    """声称「下面的对照是…」之前要确认对照那行真的会出现 —— 否则是注释替代码许愿。"""
    import backtest.run as RUN

    class FakeLoader:
        failures, provenance = {}, {}
        def __init__(self, *a, **k): pass

    class NoBench:
        def __init__(self, cfg): pass
        def run_backtest(self, **kw): return dict(BASE)          # 连 benchmark_return 都没有

    RUN.VibeLoader, RUN.ENGINES = FakeLoader, {**RUN.ENGINES, "ChinaAEngine": NoBench}
    base_to_config = type(PLAN).to_config
    try:
        type(PLAN).to_config = lambda self: {**base_to_config(self), "benchmark": "000300.SH"}
        r = RUN.run(PLAN, _Flat())
    finally:
        type(PLAN).to_config = base_to_config
        import importlib; importlib.reload(RUN)
    assert any("没有任何对照" in n for n in r.notes)
    assert not any("下面的对照是" in n for n in r.notes)
    # 说明说「没有对照」，摘要里就真的不能有对照行 —— 两者必须一致
    assert "    对照 " not in r.summary()


def test_tradeless_flat_run_has_undefined_ratios_not_zero():
    """一直空仓：没有平仓交易 ⇒ 胜率无定义；净值不动 ⇒ 夏普、信息比率无定义。都是 None，不是 0。"""
    from backtest.metrics import calc_metrics, win_rate_and_stats
    assert win_rate_and_stats([])["win_rate"] is None
    idx = pd.bdate_range("2021-01-01", periods=30)
    flat = pd.Series([100_000.0] * 30, index=idx)
    bench = pd.Series([0.001, -0.002] * 15, index=idx)
    m = calc_metrics(flat, [], 100_000.0, bench_ret=bench)
    assert m["win_rate"] is None and m["sharpe"] is None
    assert m["information_ratio"] is not None, "相对基准有波动，信息比率算得出"
    m2 = calc_metrics(flat, [], 100_000.0, bench_ret=pd.Series([0.0] * 30, index=idx))
    assert m2["information_ratio"] is None, "和基准完全一样：跟踪误差 0，信息比率无定义"
    assert m2["tracking_error"] == 0.0
    # 审计 D6：没有交易 ⇒ 平均持有期无定义；基准不动（方差 0）⇒ Beta 无定义。都不是 0
    assert m["avg_holding_days"] is None and m2["avg_holding_days"] is None
    assert m2["benchmark_beta"] is None
    assert m["benchmark_beta"] == 0.0, "基准有波动、组合不动：协方差 0，Beta 真的是 0"
    assert calc_metrics(flat, [], 100_000.0)["benchmark_beta"] is None, "没有基准"


# ── Task 3:冻结输入与离线重放 ──

FZ = {"strategy_key": "buy_and_hold", "strategy_params": {}, "strategy_class": "BuyAndHold"}


class _FreezeLoader:
    """带 cached_frame 的假 loader,freeze / replay 测试用 —— 全程不碰网络。"""

    name = "vibe"

    def __init__(self, frames, bench):
        self._frames = dict(frames)
        self._bench = dict(bench)
        self.failures: dict = {}
        self.provenance: dict = {}
        self.benchmark_failures: dict = {}
        self.benchmark_provenance: dict = {}

    def fetch(self, codes, start_date, end_date, fields=None, interval="1D"):
        out = {}
        for raw in codes:
            code = str(raw)
            is_bench = code.startswith("INDEX:")
            df = self._bench.get(code) if is_bench else self._frames.get(code)
            if df is None:
                (self.benchmark_failures if is_bench else self.failures)[code] = "假 loader 没有这份数据"
                continue
            out[code] = df.copy()
            prov = SymbolProvenance(code=code, market="index" if is_bench else "a_share",
                                    endpoint="synthetic", rows=len(df))
            (self.benchmark_provenance if is_bench else self.provenance)[code] = prov
        return out

    def cached_frame(self, code, start_date, end_date):
        code = str(code)
        df = self._frames.get(code) or self._bench.get(code)
        return None if df is None else df.copy()


def _frozen_pair(tmp_path):
    """跑一次带冻结的原始回测,返回 (run_dir, result, frames, bench)。"""
    from backtest.strategies import BuyAndHold
    frames = _frames(600, ("600519.SH",))
    bench = _frames(600, ("INDEX:sh000300",))
    loader = _FreezeLoader(frames, bench)
    plan = plan_backtest(codes=["600519.SH"], start="2021-01-01", end="2025-12-31", style="long")
    result = run(plan, BuyAndHold(), run_dir=tmp_path, loader=loader, freeze=True, freeze_meta=FZ)
    return tmp_path, result, frames, bench


def test_run_freezes_inputs_and_registers_in_run_card(tmp_path):
    import json as _json
    from backtest.input_snapshot import read_inputs, read_manifest, SnapshotRef
    run_dir, result, frames, _bench = _frozen_pair(tmp_path)
    assert result.input_snapshot is not None
    card = _json.loads((run_dir / "run_card.json").read_text(encoding="utf-8"))
    snap = card["reproducibility"]["input_snapshot"]
    assert snap == result.input_snapshot.to_dict()
    got = read_inputs(run_dir, SnapshotRef.from_dict(snap))
    # 策略看到的最终帧 + 基准帧都被冻结
    assert set(got) == {"600519.SH", "INDEX:sh000300"}
    pd.testing.assert_frame_equal(got["600519.SH"], frames["600519.SH"], check_dtype=True)
    manifest = read_manifest(run_dir, result.input_snapshot)
    roles = {e["code"]: e["role"] for e in manifest["frames"]}
    assert roles == {"600519.SH": "stock", "INDEX:sh000300": "benchmark"}
    # 元数据里带着引擎 / 策略指纹与来源,重放靠它们拒绝漂移
    assert manifest["metadata"]["engine"]["class"] == "ChinaAEngine"
    assert len(manifest["metadata"]["engine"]["fingerprint"]) == 64
    assert manifest["metadata"]["strategy_key"] == "buy_and_hold"
    assert manifest["metadata"]["provenance"]["600519.SH"]["endpoint"] == "synthetic"


def test_run_without_freeze_flag_has_no_snapshot(tmp_path):
    from backtest.strategies import BuyAndHold
    frames = _frames(600, ("600519.SH",))
    loader = _FreezeLoader(frames, _frames(600, ("INDEX:sh000300",)))
    plan = plan_backtest(codes=["600519.SH"], start="2021-01-01", end="2025-12-31", style="long")
    result = run(plan, BuyAndHold(), run_dir=tmp_path, loader=loader)
    assert result.input_snapshot is None
    assert not (tmp_path / "snapshots").exists()


def test_freeze_failure_is_disclosed_not_fatal(tmp_path, monkeypatch):
    """快照写不下去(磁盘满、权限)不该炸掉一次已经跑完的回测 —— 但必须说出来:
    这次运行只可追溯、不可重放。"""
    import backtest.run as RUN
    from backtest.strategies import BuyAndHold

    def _boom(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(RUN, "freeze_inputs", _boom)
    frames = _frames(600, ("600519.SH",))
    loader = _FreezeLoader(frames, _frames(600, ("INDEX:sh000300",)))
    plan = plan_backtest(codes=["600519.SH"], start="2021-01-01", end="2025-12-31", style="long")
    result = run(plan, BuyAndHold(), run_dir=tmp_path, loader=loader, freeze=True, freeze_meta=FZ)
    assert result.input_snapshot is None
    assert any("未保存快照" in n and "disk full" in n for n in result.notes)
    assert any("未保存快照" in n for n in _result_view(result)["required_disclosures"])


def test_replay_reproduces_run_offline(tmp_path, monkeypatch):
    import json as _json
    import subprocess
    from backtest.run import replay_run
    run_dir, r1, _, _ = _frozen_pair(tmp_path / "orig")

    def _boom(*args, **kwargs):
        raise AssertionError("重放碰了子进程 / 网络")

    monkeypatch.setattr(subprocess, "run", _boom)
    out = tmp_path / "replay"
    r2 = replay_run(run_dir, out, parent_run_id="bt-parent-1")
    # 重新冻结出的快照与原运行完全一致(确定性:manifest 无时间戳)
    assert r2.input_snapshot.to_dict() == r1.input_snapshot.to_dict()
    # 产物逐字节一致
    for name in ("trades.csv", "equity.csv"):
        assert (run_dir / "artifacts" / name).read_bytes() == (out / "artifacts" / name).read_bytes(), name
    # 标量指标一致
    for key in ("total_return", "trade_count", "max_drawdown", "sharpe", "benchmark_return", "execution_fees"):
        assert r2.metrics.get(key) == r1.metrics.get(key), key
    # provenance 从快照恢复
    assert r2.provenance["600519.SH"].endpoint == "synthetic"
    # 卡片登记父运行
    card2 = _json.loads((out / "run_card.json").read_text(encoding="utf-8"))
    assert card2["reproducibility"]["parent_run_id"] == "bt-parent-1"
    assert card2["reproducibility"]["input_snapshot"]["snapshot_id"] == r1.input_snapshot.snapshot_id
    md = (out / "run_card.md").read_text(encoding="utf-8")
    assert r1.input_snapshot.snapshot_id in md and "bt-parent-1" in md


def test_replay_refuses_when_refrozen_fingerprint_drifts(tmp_path, monkeypatch):
    """重新冻结的指纹与原运行对不上 = 帧重建漂移:「指纹一致才算数」在运行时强制,
    拒绝并给原因 —— 不因「重放跑完了」就返回 ok。"""
    import dataclasses
    import backtest.run as RUN
    from backtest.input_snapshot import SnapshotError
    from backtest.run import replay_run
    run_dir, r1, _, _ = _frozen_pair(tmp_path / "orig")
    real_run = RUN.run

    def _drift(*args, **kwargs):
        result = real_run(*args, **kwargs)
        drifted = dataclasses.replace(result.input_snapshot, snapshot_id="snap-0000000000000000")
        return dataclasses.replace(result, input_snapshot=drifted)

    monkeypatch.setattr(RUN, "run", _drift)
    with pytest.raises(SnapshotError, match="不一致"):
        replay_run(run_dir, tmp_path / "replay")
    assert r1.input_snapshot is not None


def test_replay_refuses_when_refreeze_lost_the_snapshot(tmp_path, monkeypatch):
    """重放的重冻结没产出快照(写失败)—— 无法与原运行比对指纹,这次重放同样不算数。"""
    import dataclasses
    import backtest.run as RUN
    from backtest.input_snapshot import SnapshotError
    from backtest.run import replay_run
    run_dir, _, _, _ = _frozen_pair(tmp_path / "orig")
    real_run = RUN.run

    def _lost(*args, **kwargs):
        return dataclasses.replace(real_run(*args, **kwargs), input_snapshot=None)

    monkeypatch.setattr(RUN, "run", _lost)
    with pytest.raises(SnapshotError, match="没有产出冻结快照"):
        replay_run(run_dir, tmp_path / "replay")


def test_replay_without_frozen_inputs_says_traceable_only(tmp_path):
    from backtest.input_snapshot import SnapshotError
    from backtest.run import replay_run
    from backtest.run_card import write_run_card
    write_run_card(tmp_path, config={"codes": ["600519.SH"], "interval": "1D"}, metrics={"total_return": 0.1})
    with pytest.raises(SnapshotError, match="冻结|重放"):
        replay_run(tmp_path, tmp_path / "out")
    # 没有 run_card 的目录同样说清楚,不炸成 traceback
    with pytest.raises(SnapshotError):
        replay_run(tmp_path / "empty", tmp_path / "out2")


def _tamper_manifest(run_dir, ref, mutate):
    """改 manifest 元数据并同步卡片里的摘要 —— 让语义校验(指纹 / 策略 / 富化)成为拦截点。"""
    import hashlib
    import json as _json
    mp = run_dir / "snapshots" / ref.snapshot_id / "manifest.json"
    m = _json.loads(mp.read_text(encoding="utf-8"))
    mutate(m)
    blob = _json.dumps(m, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    mp.write_bytes(blob)
    sha = hashlib.sha256(blob).hexdigest()
    card_path = run_dir / "run_card.json"
    card = _json.loads(card_path.read_text(encoding="utf-8"))
    card["reproducibility"]["input_snapshot"]["manifest_sha256"] = sha
    card_path.write_text(_json.dumps(card, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return sha


def test_replay_rejects_engine_fingerprint_drift(tmp_path):
    from backtest.input_snapshot import SnapshotError
    from backtest.run import replay_run
    run_dir, r1, _, _ = _frozen_pair(tmp_path / "orig")
    _tamper_manifest(run_dir, r1.input_snapshot,
                     lambda m: m["metadata"]["engine"].__setitem__("fingerprint", "0" * 64))
    with pytest.raises(SnapshotError, match="漂移|指纹"):
        replay_run(run_dir, tmp_path / "out")


def test_replay_rejects_unknown_strategy(tmp_path):
    from backtest.input_snapshot import SnapshotError
    from backtest.run import replay_run
    run_dir, r1, _, _ = _frozen_pair(tmp_path / "orig")
    _tamper_manifest(run_dir, r1.input_snapshot,
                     lambda m: m["metadata"].__setitem__("strategy_key", "nope"))
    with pytest.raises(SnapshotError, match="策略"):
        replay_run(run_dir, tmp_path / "out")


def test_replay_rejects_strategy_source_drift(tmp_path):
    from backtest.input_snapshot import SnapshotError
    from backtest.run import replay_run
    run_dir, r1, _, _ = _frozen_pair(tmp_path / "orig")
    _tamper_manifest(run_dir, r1.input_snapshot,
                     lambda m: m["metadata"].__setitem__("strategy_fingerprint", "f" * 64))
    with pytest.raises(SnapshotError, match="策略"):
        replay_run(run_dir, tmp_path / "out")


def test_replay_rejects_online_enrichment_config(tmp_path):
    """原运行开了在线富化(基本面 / 事件 / 优化器)时,冻结的行情不足以离线复现 ——
    重放必须拒绝,而不是拿纯行情跑出一份看着正常的结果。"""
    from backtest.input_snapshot import SnapshotError
    from backtest.run import replay_run
    run_dir, r1, _, _ = _frozen_pair(tmp_path / "orig")

    def _mutate(m):
        m["metadata"]["config"]["online_enrichment"]["fundamental_fields"] = True

    _tamper_manifest(run_dir, r1.input_snapshot, _mutate)
    with pytest.raises(SnapshotError, match="富化"):
        replay_run(run_dir, tmp_path / "out")


def _rich_sample():
    """小型 A 股样本:两只票、价格有起伏(有成交有费用)、A 中段停 20 个交易日(缺口)、
    某日开盘封在涨停价(涨跌停判定用得到 raw_open/raw_pre_close)、外加基准指数。"""
    import numpy as np
    idx = pd.date_range("2021-01-04", periods=560, freq="B").astype("datetime64[ns]")
    rng = np.random.default_rng(42)

    def _path(n, seed_close):
        steps = rng.normal(0.0005, 0.02, n)
        return seed_close * (1 + steps).cumprod()

    def _frame_for(closes, halt=None, limit_up_bar=None):
        df = pd.DataFrame({
            "open": closes, "high": closes * 1.02, "low": closes * 0.98,
            "close": closes, "volume": rng.integers(1_000, 50_000, len(closes)).astype("float64"),
        }, index=idx[:len(closes)])
        prev_close = df["close"].shift(1).fillna(df["close"].iloc[0])
        df["raw_pre_close"] = prev_close
        df["raw_open"] = df["close"]
        if limit_up_bar is not None:
            # 开盘就封死涨停:raw_pre_close × 1.10 四舍五入到分 —— 引擎按封板拒单
            df.iloc[limit_up_bar, df.columns.get_loc("raw_open")] = round(float(prev_close.iloc[limit_up_bar]) * 1.10, 2)
        if halt is not None:
            # 停牌 = 那 20 个交易日**没有行**,不是补 0
            df = df.drop(df.index[halt[0]:halt[1]])
        return df

    closes_a = _path(560, 20.0)
    closes_b = _path(560, 8.0)
    bench_closes = _path(560, 3900.0)
    frames = {
        "600519.SH": _frame_for(closes_a, halt=(100, 120), limit_up_bar=300),
        "300308.SZ": _frame_for(closes_b),
        "INDEX:sh000300": _frame_for(bench_closes),
    }
    return frames


def test_replay_parity_on_rich_sample_with_halt_limit_and_benchmark(tmp_path, monkeypatch):
    """计划口径的集成测试:含停牌缺口、涨停封板辅助列与基准的小样本,断网重放后
    逐笔成交(trades.csv)、费用与每日权益(equity.csv)、关键指标与原运行逐项一致。"""
    from backtest.run import replay_run
    from backtest.strategies import MaCross
    frames = _rich_sample()
    stock_frames = {c: f for c, f in frames.items() if not c.startswith("INDEX:")}
    bench_frames = {c: f for c, f in frames.items() if c.startswith("INDEX:")}
    loader = _FreezeLoader(stock_frames, bench_frames)
    plan = plan_backtest(codes=list(stock_frames), start="2021-01-04", end="2025-12-31", style="long")
    fz = {"strategy_key": "ma_cross", "strategy_params": {"fast": 5, "slow": 20}, "strategy_class": "MaCross"}
    r1 = run(plan, MaCross(5, 20), run_dir=tmp_path / "orig", loader=loader, freeze=True, freeze_meta=fz)
    assert r1.input_snapshot is not None

    def _boom(*args, **kwargs):
        raise AssertionError("重放碰了子进程 / 网络")

    import subprocess
    monkeypatch.setattr(subprocess, "run", _boom)
    r2 = replay_run(tmp_path / "orig", tmp_path / "replay", parent_run_id=r1.input_snapshot.snapshot_id)
    assert r2.input_snapshot.to_dict() == r1.input_snapshot.to_dict()
    for name in ("trades.csv", "equity.csv", "positions.csv"):
        assert (tmp_path / "orig" / "artifacts" / name).read_bytes() == \
               (tmp_path / "replay" / "artifacts" / name).read_bytes(), name
    for key in ("total_return", "trade_count", "fill_count", "execution_fees", "max_drawdown", "sharpe"):
        assert r2.metrics.get(key) == r1.metrics.get(key), key
    # 冻结里确实带着停牌缺口与涨跌停辅助列(不是只有 OHLCV 的"简化版")
    from backtest.input_snapshot import read_inputs, SnapshotRef
    got = read_inputs(tmp_path / "orig", SnapshotRef.from_dict(r1.input_snapshot.to_dict()))
    a = got["600519.SH"]
    assert len(a) == len(frames["600519.SH"])          # 缺口保留:停牌日没有行
    assert "raw_open" in a.columns and "raw_pre_close" in a.columns
    assert set(got) == set(frames)                     # 基准也冻了


def test_frozen_inputs_are_independent_of_later_frame_changes(tmp_path):
    """原数据缓存改动不影响已冻结输入:冻结是序列化快照,不是对原帧的引用。"""
    from backtest.input_snapshot import freeze_inputs, read_inputs
    df = _frames(30)["600519.SH"]                      # 常量列:close/volume 都是 1.0
    ref = freeze_inputs(tmp_path, {"600519.SH": df}, {})
    df.loc[df.index[3], "close"] = 999.0               # 冻结之后原帧被改
    df.loc[df.index[4], "volume"] = -1.0
    got = read_inputs(tmp_path, ref)["600519.SH"]
    assert got.loc[got.index[3], "close"] == 1.0
    assert got.loc[got.index[4], "volume"] == 1.0


def test_patch_reproducibility_updates_card_and_markdown(tmp_path):
    from backtest.run_card import patch_reproducibility, write_run_card
    d = tmp_path / "c"
    write_run_card(d, config={"codes": ["600519.SH"], "interval": "1D"}, metrics={"total_return": 0.1})
    snap = {"schema_version": 1, "snapshot_id": "snap-" + "a" * 16, "manifest_sha256": "b" * 64}
    card = patch_reproducibility(d, input_snapshot=snap, parent_run_id="bt-x")
    assert card is not None
    assert card["reproducibility"]["input_snapshot"] == snap
    assert card["reproducibility"]["parent_run_id"] == "bt-x"
    md = (d / "run_card.md").read_text(encoding="utf-8")
    assert "snap-" + "a" * 16 in md and "bt-x" in md
    # 没有卡片的目录:安静返回 None,不造一份
    assert patch_reproducibility(tmp_path / "none", input_snapshot=snap) is None
    assert not (tmp_path / "none").exists()

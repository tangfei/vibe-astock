"""把闸口、取数、引擎接起来 —— 回测的对外入口。

    plan = plan_backtest(codes=["600519.SH"], start="2022-01-01", end="2025-12-31", style="long")
    if not plan:            # Refusal 的 __bool__ 是 False
        print(plan.reason); return
    result = run(plan, MaCross(20, 60))

🔴 **限制随结果一起走**（``Result.limits``）。回测结果最容易被误读的地方不是数字算错，
   而是读的人不知道它是在什么约束下算出来的 —— 拿 T+1 市场的回测当日内策略的依据、
   拿两只票的组合当分散化的证据。所以限制不是附注，是结果的一部分。
"""

from __future__ import annotations

import json
import logging
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Protocol, cast

import pandas as pd

from backtest.engines.china_a import ChinaAEngine
from backtest.engines.global_equity import GlobalEquityEngine
from backtest.gate import Plan, Refusal, plan_backtest
from backtest.input_snapshot import (
    SnapshotError,
    SnapshotLoader,
    SnapshotRef,
    engine_fingerprint,
    freeze_inputs,
    read_inputs,
    read_manifest,
    strategy_fingerprint,
)
from backtest.loader import SymbolProvenance, VibeLoader, index_spec
from backtest.run_card import patch_reproducibility
from backtest.strategies import BUILTIN

logger = logging.getLogger(__name__)

ENGINES = {"ChinaAEngine": ChinaAEngine, "GlobalEquityEngine": GlobalEquityEngine}
# 港股和美股共用一个引擎，靠 market 参数切规则；不传就是美股规则（碎股、零费用、滑点 0.05%）。
# 🔴 之前漏传，港股一直按美股规则在跑，而闸口披露写的是 100 股一手、印花税双边 ⇒ 报告和实际算法对不上。
SUBMARKET = {"hk_equity": "hk", "us_equity": "us"}
BARS_PER_YEAR = 252     # 日线


class Strategy(Protocol):
    def generate(self, data_map: Dict[str, pd.DataFrame]) -> Dict[str, pd.Series]: ...


@dataclass
class Result:
    metrics: Dict[str, Any]
    plan: Plan
    strategy: str
    provenance: Dict[str, SymbolProvenance]
    limits: List[str]
    notes: List[str]
    run_dir: Path
    missing: Dict[str, str] = field(default_factory=dict)
    #: 对照指数的来源（取到时）；与标的来源分开放
    benchmark: Optional[SymbolProvenance] = None
    #: 月度 / 年度表、最深几段回撤、画图序列 —— 全部读自引擎写出的 equity.csv
    report: Optional[Dict[str, Any]] = None
    #: 冻结输入快照引用（freeze=True 且保存成功时）；None = 这次运行只可追溯、不可重放
    input_snapshot: Optional[SnapshotRef] = None

    def summary(self) -> str:
        m = self.metrics
        def pct(k: str) -> str:
            v = m.get(k)
            return f"{v * 100:.2f}%" if isinstance(v, (int, float)) else "—"
        def num(k: str, nd: int = 2) -> str:
            v = m.get(k)
            return f"{v:.{nd}f}" if isinstance(v, (int, float)) else "—"
        lines = [
            f"【{self.plan.market.label} · {self.plan.style.label}】{self.strategy}",
            f"标的 {', '.join(self.plan.codes)}   区间 {self.plan.start} → {self.plan.end}",
            "",
            f"  总收益 {pct('total_return')}    年化 {pct('annual_return')}    最大回撤 {pct('max_drawdown')}",
            f"  夏普 {num('sharpe')}    卡玛 {num('calmar')}    索提诺 {num('sortino')}",
            f"  交易 {m.get('trade_count', '—')} 笔    胜率 {pct('win_rate')}    盈亏比 {num('profit_loss_ratio')}",
        ]
        # `benchmark_return` 是**等权自基准**（就是这几只标的本身买入持有），不是指数。
        # 名字叫 benchmark，不说清楚就会被当成沪深300 / 标普 —— 那是完全不同的结论。
        bench = self.metrics.get("benchmark_return")
        if isinstance(bench, (int, float)):
            ticker = self.metrics.get("benchmark_ticker")
            label = self.metrics.get("benchmark_label") or ticker
            what = f"指数 {label}（价格序列，不含分红再投资）" if ticker else "初始等权持有这几只标的本身（不是指数；无再平衡、不计费用；缺报价沿用前值，首笔报价前留现金）"
            lines.append(f"  对照 {bench * 100:.2f}%    ← {what}")
            hold = self.metrics.get("hold_return")
            if ticker and isinstance(hold, (int, float)):
                lines.append(f"  标的本身买入持有 {hold * 100:.2f}%    ← 初始等权、不再平衡、不计费用")
        if self.missing:
            lines += ["", "取不到数据（未参与回测）："] + [f"  · {c}：{why}" for c, why in self.missing.items()]
        lines += ["", "这次回测的限制（读结果前先看）："] + [f"  · {x}" for x in self.limits]
        lines += ["", "口径："] + [f"  · {x}" for x in self.notes]
        lines += ["", "数据来源："]
        for c, p in self.provenance.items():
            lines.append(f"  · {c}  {p.endpoint}  {p.rows} 根 {p.first_bar}→{p.last_bar}"
                         + (f"  [{p.note}]" if p.note else ""))
        return "\n".join(lines)


class BacktestNotValid(RuntimeError):
    """跑到一半发现这次回测不成立 —— **中止，不出报告**。

    闸口是在拿到数据之前判的，只能按日历估。真实数据到手、信号算出来之后，
    还有两件事只有这时候才知道 —— 而它们都会产出一份看着完全正常的报告。
    """


class _Guarded:
    """夹在策略与引擎之间的一道检查。

    放这里是因为它要同时看到**真实数据**和**真实信号**，而引擎恰好在取完数、
    喂给策略的那一刻两样都有。检查不过就抛，让回测**在出报告之前**死掉。
    """

    def __init__(self, inner: Strategy, plan: Plan, capture_frames: bool = False) -> None:
        self.inner, self.plan = inner, plan
        self.name = getattr(inner, "name", type(inner).__name__)
        self.note: str = ""
        #: 要冻结的帧：策略**实际看到**的那份（富化之后、模拟之前）
        self.frozen: Dict[str, pd.DataFrame] = {}
        self.capture_frames = capture_frames

    def generate(self, data_map: Dict[str, pd.DataFrame]) -> Dict[str, pd.Series]:
        # ① 样本够不够 —— 按**实际 bar 数**，不是按日历估的那个数。
        #    次新股、长期停牌、数据源缺失都会让实际根数远少于估算；
        #    闸口放行了，回测在 40 根 bar 上跑完，报告写着「长线」。
        bars = {c: len(df) for c, df in data_map.items()}
        if not bars:
            raise BacktestNotValid("一只标的的数据都没取到")
        longest = max(bars.values())
        need = self.plan.style.min_bars
        # 带预热的策略（如 RSRS 前 600 多根只算指标）：能持有的只有「实际根数 − 预热」那么多。
        # 不算进来的话，5 年数据里真正参与的可能只有几个月，报告却照写「长线」。
        # 先查这一条：连口径本身的根数都不够时，也要一次说清合计要多少，不然挪了起点还会再被拒一次。
        warm = int(getattr(self.inner, "warmup_bars", 0) or 0)
        if warm and longest - warm < need:
            short = need + warm - longest
            raise BacktestNotValid(
                f"{self.name}前 {warm} 根日线只用来算指标、不持有；{self.plan.style.label}要 {need} 根能持有的日线，"
                f"一共至少 {need + warm} 根，实际只有 {longest} 根，还差 {short} 根（约 {max(1, round(short / 21))} 个月）。"
                f"把起点往前挪，或{getattr(self.inner, 'warmup_remedy', '调短策略的预热窗口')}"
            )
        if longest < need:
            raise BacktestNotValid(
                f"{self.plan.style.label}至少要 {need} 根日线，实际只有 {longest} 根"
                f"（{', '.join(f'{c} {n} 根' for c, n in sorted(bars.items()))}）。"
                f"{self.plan.style.why_min}"
            )
        # 单只票**自己**够不够 —— 与整体用同一个门槛。
        # ⚠️ 第一版这里写的是「不足最长的一半才提示」，那是我自己发明的门槛，留了个洞：
        #    长线要 480 根，A 有 600 根、B 有 400 根 —— 整体过关，B 也够不上「一半」线，
        #    于是 B 带着不足的历史参与回测，而**报告里一个字都不说**。
        #    ⇒ 判据只用一个：低于这个口径的最低要求就说出来。不致命(组合整体够)，但必须看得见。
        thin = {c: n for c, n in bars.items() if n < need + warm}
        if thin:
            self.note = (
                f"以下标的自身历史不足{self.plan.style.label}所需的 {need} 根"
                + (f"（另有前 {warm} 根只算指标、不持有，合计要 {need + warm} 根）" if warm else "") +
                "，它们仍参与了回测，但各自的胜率 / 盈亏比只是少数几笔的偶然：" +
                "、".join(f"{c} 仅 {n} 根" for c, n in sorted(thin.items()))
            )

        if self.capture_frames:
            # 冻结点放在检查之后、策略消费之前：策略看到的就是帧里存的
            self.frozen.update({c: df.copy() for c, df in data_map.items()})

        sig = self.inner.generate(data_map)

        # ② 策略发了引擎会**静默拒掉**的信号 —— 那样报告描述的是另一个策略
        # ⚠️ 判据只看**市场**，不看调用方声明了什么。
        #    带上 `and not plan.allow_short` 会留一个洞：手搓 Plan 绕过闸口时，
        #    (A股 + allow_short=True) 这种组合会跳过检查、做空单被引擎静默拒掉。
        #    ⛔ 也不能改成 `or`：那会把「美股 + 调用方没声明做空」误杀，
        #       而美股本来就能做空、引擎会正常成交，没有任何静默丢弃。
        if not self.plan.market.can_short:
            offenders = {}
            for code, ser in (sig or {}).items():
                if not isinstance(ser, pd.Series):
                    continue
                n = int((pd.to_numeric(ser, errors="coerce") < 0).sum())
                if n:
                    offenders[code] = n
            if offenders:
                raise BacktestNotValid(
                    f"策略发出了做空信号（{', '.join(f'{c} {n} 次' for c, n in sorted(offenders.items()))}），"
                    f"而{self.plan.market.label}不允许做空 —— 引擎会把这些单**静默拒掉**，"
                    f"跑出来的是「删掉所有做空信号后的策略」，不是你写的那个。已中止"
                )
        return sig


def make_engine(plan: Plan, config: Dict[str, Any]):
    """按计划的市场建引擎：A 股引擎只有一套规则，港美股引擎要告诉它是哪个市场。"""
    cls = ENGINES[plan.market.engine]
    if cls is GlobalEquityEngine:
        return cls(config, market=SUBMARKET[plan.market.key])
    return cls(config)


def _freeze_metadata(plan: Plan, config: Dict[str, Any], engine: Any, strategy: Strategy,
                     loader: Any, bench_meta: Optional[Dict[str, Any]],
                     freeze_meta: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """冻结进 manifest 的元数据 —— 重放靠它认出「还是那次运行」:
    引擎 / 策略类与指纹、计划参数、每只票的来源、以及有没有开在线富化。
    🔴 里面**没有时间戳、没有本机绝对路径**:相同输入必须冻结出相同指纹。"""
    fz = dict(freeze_meta or {})
    asked = set(plan.codes)
    meta: Dict[str, Any] = {
        "strategy_key": fz.get("strategy_key"),
        "strategy_params": fz.get("strategy_params") or {},
        "strategy_class": fz.get("strategy_class") or type(strategy).__name__,
        "strategy_fingerprint": strategy_fingerprint(type(strategy)),
        "engine": {"class": type(engine).__name__, "fingerprint": engine_fingerprint(type(engine))},
        "config": {
            "codes": list(plan.codes), "start": plan.start, "end": plan.end,
            "style": plan.style.key, "market": plan.market.key,
            "interval": config.get("interval", "1D"), "initial_cash": plan.initial_cash,
            "allow_short": plan.allow_short, "benchmark": config.get("benchmark"),
            "online_enrichment": {k: bool(config.get(k))
                                  for k in ("fundamental_fields", "event_feeds", "optimizer")},
        },
        "plan": {"codes": list(plan.codes), "start": plan.start, "end": plan.end,
                 "style": plan.style.key, "initial_cash": plan.initial_cash,
                 "allow_short": plan.allow_short},
        "provenance": {c: asdict(p) for c, p in (getattr(loader, "provenance", None) or {}).items()
                       if c in asked},
    }
    if bench_meta:
        meta["benchmark_provenance"] = bench_meta
    return meta


def _freeze_run(run_dir: Path, plan: Plan, config: Dict[str, Any], engine: Any, strategy: Strategy,
                loader: Any, guarded: _Guarded, metrics: Dict[str, Any],
                freeze_meta: Optional[Dict[str, Any]], parent_run_id: Optional[str]) -> SnapshotRef:
    """冻结这次运行的最终输入并登记进 run_card。异常交给调用方披露,不在这里吞。"""
    frozen = dict(guarded.frozen)
    bench_ticker = metrics.get("benchmark_ticker")
    bench_meta = None
    if bench_ticker and hasattr(loader, "cached_frame"):
        bench_frame = loader.cached_frame(bench_ticker, config.get("start_date", ""), config.get("end_date", ""))
        if bench_frame is not None:
            frozen[str(bench_ticker)] = bench_frame
            bp = (getattr(loader, "benchmark_provenance", None) or {}).get(bench_ticker)
            if bp is not None:
                bench_meta = {str(bench_ticker): asdict(bp)}
    meta = _freeze_metadata(plan, config, engine, strategy, loader, bench_meta, freeze_meta)
    ref = freeze_inputs(run_dir, frozen, meta)
    patch_reproducibility(run_dir, input_snapshot=ref.to_dict(), parent_run_id=parent_run_id)
    return ref


def run(plan: Plan | Refusal, strategy: Strategy, run_dir: Optional[Path] = None,
        python: Optional[str] = None,
        # VibeLoader 或 SnapshotLoader(离线重放)——引擎与冻结只用 fetch / cached_frame /
        # failures / provenance / benchmark_* 这几个共同接口,所以这里不钉死具体类
        loader: Optional[Any] = None,
        config_overrides: Optional[Dict[str, Any]] = None,
        freeze: bool = False, freeze_meta: Optional[Dict[str, Any]] = None,
        parent_run_id: Optional[str] = None) -> Result:
    """按闸口给的计划跑一次回测。

    传进来的若是 :class:`Refusal`，直接抛 —— 调用方本该先看闸口的结论。

    ``freeze=True`` 时把策略实际看到的最终帧(+基准帧)冻成快照,引用登记进 run_card
    与 ``Result.input_snapshot``。快照写失败**不炸掉已跑完的回测**,但必须在 notes 里
    说清「未保存快照,只可追溯、不可重放」。
    """
    if isinstance(plan, Refusal):
        raise ValueError(f"闸口拒绝了这次回测：{plan.reason}（{plan.remedy}）")

    run_dir = Path(run_dir) if run_dir else Path(tempfile.mkdtemp(prefix="backtest-"))
    run_dir.mkdir(parents=True, exist_ok=True)

    # 传进来的 loader 会被复用（参数敏感度重跑时同一份数据只取一次）
    loader = loader if loader is not None else VibeLoader(out_dir=run_dir / "data", python=python)
    config = {**plan.to_config(), **(config_overrides or {})}
    engine = make_engine(plan, config)

    guarded = _Guarded(strategy, plan, capture_frames=freeze)
    try:
        metrics = engine.run_backtest(
            config=config, loader=loader, signal_engine=guarded,
            run_dir=run_dir, bars_per_year=BARS_PER_YEAR,
        )
    except BacktestNotValid as exc:
        failed = {c: why for c, why in loader.failures.items() if c in plan.codes}
        if not failed:
            raise
        # 守卫只看取回的样本；部分标的没取到时，不能只用其余标的的样本
        # 不足来给整个计划下「不成立」的结论。保留两类原因，作为数据错误。
        details = "；".join(f"{c}：{why}" for c, why in failed.items())
        raise RuntimeError(f"回测数据不完整（{details}）；已取得样本的限制：{exc}") from exc

    # 取不到的票**要说出来**。引擎那边只是把它们从 data_map 里漏掉，
    # 结果照样算得出来 —— 读的人会以为三只票都在里面，其实只跑了两只。
    # 🔴 只报**用户点名的标的**。同一个 loader 实例还会被 benchmark 那条路用到
    #    （base.py 把它一起传过去），基准取数失败会落在同一个 failures 里 ——
    #    不过滤的话，报告会写「你的某只标的没参与回测」，而那根本不是用户的标的。
    asked = set(plan.codes)
    missing = {c: why for c, why in loader.failures.items() if c in asked}
    if missing:
        logger.warning("以下标的没有参与回测：%s", ", ".join(missing))

    notes = list(plan.notes)
    if guarded.note:
        notes.append(guarded.note)
    # 策略自己的口径（如 RSRS 的方法出处、预热期、平仓记录太少）：要拿到成交结果才写得出来
    strategy_notes = getattr(strategy, "result_notes", None)
    if callable(strategy_notes):
        notes.extend(x for x in strategy_notes(metrics) if x)
    # 指定了指数基准却没取到时，报告只是**少一行**，看起来仍是一份完整的报告。
    # 日志在服务端 / Notebook / 界面里对用户不可见 ⇒ 这件事必须进结果本身。
    # （闸口按市场填 INDEX_BENCHMARKS 里的指数，见 gate.py。）
    wanted = config.get("benchmark")
    spec = index_spec(wanted) if isinstance(wanted, str) else None
    if metrics.get("benchmark_ticker"):
        hit = index_spec(metrics["benchmark_ticker"])
        if hit:
            metrics["benchmark_label"] = hit.label
    if wanted and wanted != "auto" and not metrics.get("benchmark_ticker"):
        # ⚠️ 声称「下面的对照是…」之前得确认对照那一行真的会出现 ——
        #    否则就是**注释替代码许愿**：摘要里没有对照行，说明却说有。
        fallback = metrics.get("benchmark_return")
        why = (getattr(loader, "benchmark_failures", None) or {}).get(wanted) or metrics.get("benchmark_gap")
        name = f"{spec.label}（{wanted}）" if spec else wanted
        reason = f"（{why}）" if why else ""
        notes.append(
            f"指定的基准 {name} 没有取到{reason}，下面的对照是等权买入持有这几只标的本身，不是该指数"
            if isinstance(fallback, (int, float)) and fallback == fallback
            else f"指定的基准 {name} 没有取到{reason}，本次**没有任何对照**"
        )
    input_snapshot: Optional[SnapshotRef] = None
    if freeze:
        try:
            input_snapshot = _freeze_run(run_dir, plan, config, engine, strategy, loader,
                                         guarded, metrics, freeze_meta, parent_run_id)
        except Exception as exc:                    # noqa: BLE001
            # 快照失败不该炸掉一次已经跑完的回测 —— 但必须说出来:
            # 这次运行从此只可追溯(run_card + artifacts),不可重放。
            notes.append(f"未保存快照（{type(exc).__name__}: {exc}）；这次运行只可追溯、不可重放")
            input_snapshot = None

    report = None
    equity_csv = run_dir / "artifacts" / "equity.csv"
    if equity_csv.exists():
        from backtest.report_data import report_tables
        try:
            report = report_tables(equity_csv, plan.initial_cash)
        except (ValueError, KeyError) as exc:
            notes.append(f"月度 / 年度表没有生成（{exc}），只给出汇总指标")
    return Result(
        metrics=metrics, plan=plan, strategy=guarded.name,
        provenance={c: p for c, p in loader.provenance.items() if c in asked},
        limits=list(plan.limits), notes=notes,
        run_dir=run_dir, missing=missing,
        benchmark=(getattr(loader, "benchmark_provenance", None) or {}).get(metrics.get("benchmark_ticker") or ""),
        report=report,
        input_snapshot=input_snapshot,
    )


def replay_run(source_run_dir: Path | str, out_dir: Optional[Path | str] = None,
               parent_run_id: Optional[str] = None) -> Result:
    """离线重放一次冻结过的运行 —— 只读源运行目录里的快照,全程不碰网络与取数层。

    拒绝(:class:`SnapshotError`,都带原因):没有 run_card、没有冻结输入(旧运行只可追溯)、
    快照被篡改 / 缺文件 / 版本不符、引擎或策略代码漂移、策略未知、
    原运行开了在线富化(冻结行情不足以复现)、闸口在重放时拒绝、重冻结没产出快照
    或指纹与原运行对不上。
    重放跑完会**重新冻结**同一份输入:指纹与原运行一致才算数(确定性校验,运行时强制)。
    """
    source = Path(source_run_dir)
    card_path = source / "run_card.json"
    if not card_path.is_file():
        raise SnapshotError(f"运行目录里没有 run_card.json,找不到冻结输入:{source.name}")
    try:
        card = json.loads(card_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise SnapshotError(f"run_card.json 不是合法 JSON:{exc}") from exc
    repro = card.get("reproducibility") or {}
    snap = repro.get("input_snapshot")
    if not isinstance(snap, dict):
        raise SnapshotError("这次运行没有冻结输入 —— 无法重放;旧运行只能通过 run_card 与产物追溯")
    ref = SnapshotRef.from_dict(snap)
    manifest = read_manifest(source, ref)
    meta = manifest.get("metadata") or {}

    engine_info = meta.get("engine") or {}
    engine_cls = ENGINES.get(str(engine_info.get("class") or ""))
    if engine_cls is None:
        raise SnapshotError(f"快照记录的引擎不存在:{engine_info.get('class')!r} —— 无法重放")
    if engine_fingerprint(engine_cls) != engine_info.get("fingerprint"):
        raise SnapshotError("引擎代码指纹不一致(漂移)—— 不在另一套引擎规则上重放")

    key = meta.get("strategy_key")
    if not isinstance(key, str) or key not in BUILTIN:
        raise SnapshotError(f"快照记录的策略未知:{key!r} —— 无法重放")
    strategy_cls = cast(type, BUILTIN[key])     # BUILTIN 声明成 Callable;这里拿来构造实例,就是类
    if str(meta.get("strategy_class") or strategy_cls.__name__) != strategy_cls.__name__:
        raise SnapshotError("快照记录的策略类名与当前实现不符 —— 策略代码可能漂移了")
    if strategy_fingerprint(strategy_cls) != meta.get("strategy_fingerprint"):
        raise SnapshotError("策略源码指纹不一致(漂移)—— 不在另一套策略代码上重放")
    params = meta.get("strategy_params") or {}

    enrichment = (meta.get("config") or {}).get("online_enrichment") or {}
    active = sorted(k for k, v in enrichment.items() if v)
    if active:
        raise SnapshotError(f"原运行启用了在线富化（{'、'.join(active)}）；冻结行情不足以离线复现")

    pmeta = meta.get("plan") or {}
    plan = plan_backtest(codes=pmeta.get("codes") or [], start=str(pmeta.get("start") or ""),
                         end=str(pmeta.get("end") or ""), style=str(pmeta.get("style") or "long"),
                         initial_cash=pmeta.get("initial_cash") or 1_000_000,
                         allow_short=bool(pmeta.get("allow_short")))
    if not isinstance(plan, Plan):
        raise SnapshotError(f"闸口在重放时拒绝了:{plan.reason}（{plan.remedy}）")

    frames = read_inputs(source, ref)
    provenance = {c: SymbolProvenance(**d) for c, d in (meta.get("provenance") or {}).items()}
    benchmark_provenance = {c: SymbolProvenance(**d)
                            for c, d in (meta.get("benchmark_provenance") or {}).items()}
    loader = SnapshotLoader(frames, provenance, benchmark_provenance)
    out = Path(out_dir) if out_dir is not None else source.parent / f"{source.name}--replay"
    result = run(plan, strategy_cls(**params), run_dir=out, loader=loader, freeze=True,
                 freeze_meta={"strategy_key": key, "strategy_params": params,
                              "strategy_class": strategy_cls.__name__},
                 parent_run_id=parent_run_id)
    # 确定性校验在运行时强制(本文档与 README 都承诺「指纹一致才算数」):
    # 对不上 = 帧重建漂移;没产出快照 = 没法比对 —— 都不因「重放跑完了」就算数。
    if result.input_snapshot is None:
        raise SnapshotError("重放的重冻结没有产出冻结快照(写失败)—— 无法与原运行比对指纹,这次重放不算数")
    if result.input_snapshot.snapshot_id != ref.snapshot_id:
        raise SnapshotError(f"重放重新冻结的快照指纹与原运行不一致({result.input_snapshot.snapshot_id} != {ref.snapshot_id})—— 帧重建有漂移,这次重放不算数")
    return result

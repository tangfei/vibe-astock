"""时间一致性诊断 —— 截点之后的数据被扰动 / 截断时,截点及之前的信号变不变?

日线回测的经典病是未来函数(``shift(-1)``、整段分位数回头用):回测非常好看,实盘一分钱
赚不到。本模块对**已验证快照的输入副本**做受控实验,步骤固定:

1. **基线确定性探针**:原输入复算两次,必须完全一致。对不上说明重算带随机 / 跨调用
   状态,差异归因不了 —— 报 ``insufficient`` + reason,🔴 不武断称未来依赖。
2. **变体副本**:每个交易截点(最多 3 个:首、中、末有效候选)做一份确定性副本 ——
   ``perturb`` 把截点之后的数值列乘以 ``1 + 1e-4 + 1e-5*(列序%5)``(逐列固定,不是随机数);
   ``truncate`` 直接删掉截点之后的行。截点后没有数据的截点无效(``insufficient``)。
3. **比较**:变体重算后,只在 ≤ 截点的日期上与基线比(``rtol=1e-6, atol=1e-7``,
   空值与空值相等;一侧缺信号按差异计)。有差异时**再用原输入复算一次确认**,
   排除重算的跨调用状态,才报 ``changed``。

纪律:

- 只碰副本 —— 原快照、取数缓存、成交结果都不动;交给 ``recompute`` 的也是副本。
- 不执行用户上传的任意 Python:``recompute`` 是执行器给的回调(内置策略 ``generate``
  或调用方自己的纯函数),本模块只调用它,不 eval / exec 任何源码。
- 所有状态独立标态(``TemporalCheckResult.status``),取消 / 不支持 / 样本不足都
  不返回"通过"。
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Callable, Mapping, Optional, Sequence

import numpy as np
import pandas as pd

TEMPORAL_STATUSES = (
    "no_difference_sampled",  # 采样截点上,截点后数据不影响截点及之前的信号
    "changed",                # 有截点上信号随截点后数据变化(已复算确认)
    "insufficient",           # 无有效截点,或基线 / 确认复算不确定
    "unsupported",            # 执行器没给重算回调,或没有可诊断的输入
    "error",                  # 重算 / 取消检查 / 入参出错
    "cancelled",              # 执行器取消
)

RTOL = 1e-6
ATOL = 1e-7
MAX_SAMPLES = 5
MAX_CUTOFFS = 3
# 确定性扰动因子:逐列固定 —— 随机数会让"基线两次复算一致"这条探针自己失效
_PERTURB_BASE = 1e-4
_PERTURB_STEP = 1e-5

VARIANT_MODES = ("perturb", "truncate")


@dataclass(frozen=True)
class TemporalCheckResult:
    """诊断结论 —— 状态 + 实际检查的截点 + 差异计数 + 最多 5 条差异样本 + 原因。

    ``reason`` 只在需要解释时有意义:``insufficient`` / ``error`` / ``cancelled`` /
    ``unsupported`` 说明为什么没给出结论,``changed`` 说明在哪个截点确认了依赖。
    """

    status: str
    cutoffs: tuple[str, ...] = ()
    difference_count: int = 0
    samples: tuple[dict[str, Any], ...] = ()
    reason: str = ""
    mode_results: tuple[dict[str, Any], ...] = ()

    def to_dict(self) -> dict[str, Any]:
        payload = {
            "status": self.status,
            "cutoffs": list(self.cutoffs),
            "difference_count": int(self.difference_count),
            "samples": [dict(s) for s in self.samples],
            "reason": self.reason,
        }
        if self.mode_results:
            payload["mode_results"] = [dict(r) for r in self.mode_results]
        return payload


RecomputeFn = Callable[[Mapping[str, pd.DataFrame]], Mapping[str, pd.Series]]


def check_temporal_consistency(
    inputs: Mapping[str, pd.DataFrame],
    recompute: Optional[RecomputeFn],
    cutoffs: Optional[Sequence[Any]] = None,
    *,
    cancelled: Optional[Callable[[], bool]] = None,
    variant_mode: str = "perturb",
) -> TemporalCheckResult:
    """对一组输入帧做时间一致性诊断(纯函数式:只读 ``inputs``,只写返回值)。

    Args:
        inputs: 代码 → 帧(日期索引 + 数值列)。应来自已验证快照。
        recompute: 从基础数据重算信号的回调,**不能**是切片预计算信号的捷径;
            ``None`` → ``unsupported``。
        cutoffs: 候选交易截点(Timestamp / 可解析字符串);``None`` 用全部交易日。
            只保留索引里存在、且之后还有数据的候选,取首、中、末(≤3 个)。
        cancelled: 执行器的取消探针;开工时与每个截点前各查一次。
        variant_mode: ``perturb``(扰动截点后的行)或 ``truncate``(删掉截点后的行)。

    Returns:
        :class:`TemporalCheckResult`,status 恒在 :data:`TEMPORAL_STATUSES` 里。
    """
    def result(status: str, checked: Sequence[str] = (), diff: int = 0,
               samples: Sequence[Mapping[str, Any]] = (), reason: str = "") -> TemporalCheckResult:
        return TemporalCheckResult(status, tuple(checked), int(diff),
                                   tuple(dict(s) for s in samples), reason)

    flag, why = _cancelled_state(cancelled)
    if why:
        return result("error", reason=why)
    if flag:
        return result("cancelled", reason="诊断被取消")
    if recompute is None:
        return result("unsupported", reason="执行器没有提供重算回调 —— 无法验证信号是否依赖截点后的数据")
    if not inputs:
        return result("unsupported", reason="没有可诊断的输入帧")
    if variant_mode == "both":
        checks = [check_temporal_consistency(inputs, recompute, cutoffs,
                  cancelled=cancelled, variant_mode=mode) for mode in VARIANT_MODES]
        # 失败或取消不能被另一项的采样通过掩盖;每种模式的原始结论全部保留。
        priority = ("cancelled", "error", "changed", "insufficient", "unsupported", "no_difference_sampled")
        chosen = next(r for status in priority for r in checks if r.status == status)
        records = tuple({"mode": mode, **r.to_dict()} for mode, r in zip(VARIANT_MODES, checks))
        return TemporalCheckResult(chosen.status,
            tuple(dict.fromkeys(c for r in checks for c in r.cutoffs)),
            sum(r.difference_count for r in checks),
            tuple(s for r in checks for s in r.samples)[:MAX_SAMPLES],
            "双模式诊断: " + "; ".join(f"{m}: {r.status} ({r.reason})" for m, r in zip(VARIANT_MODES, checks)), records)
    if variant_mode not in VARIANT_MODES:
        return result("error", reason=f"未知的变体模式:{variant_mode!r}(只支持 {' / '.join(VARIANT_MODES)})")

    date_set: set[pd.Timestamp] = set()
    for df in inputs.values():
        if len(df.index):
            date_set.update(df.index)
    all_dates = sorted(date_set)
    if cutoffs is None:
        candidates: list[pd.Timestamp] = list(all_dates)
    else:
        try:
            parsed = [pd.Timestamp(c) for c in cutoffs]
        except (ValueError, TypeError) as exc:
            return result("error", reason=f"截点非法,解析不了:{exc}")
        candidates = [c for c in parsed if not pd.isna(c) and c in date_set]

    # 有效截点 = 本身是交易日,且之后至少还有一行可删 / 可扰动的数据
    max_date = all_dates[-1] if all_dates else None
    valid = [c for c in candidates if max_date is not None and c < max_date]
    if not valid:
        return result("insufficient", reason="没有有效交易截点 —— 截点后没有可删 / 可扰动数据")
    selected = _select_cutoffs(valid)

    # 基线确定性探针:原输入复算两次必须一致(交给回调的也是副本)
    try:
        base1 = _normalise_signals(recompute(_copies(inputs)))
        base2 = _normalise_signals(recompute(_copies(inputs)))
    except Exception as exc:
        return result("error", reason=f"重算抛出异常:{type(exc).__name__}: {exc}")
    if _compare_upto(base1, base2, None):
        return result("insufficient",
                      reason="基线两次复算不一致(非确定性)—— 差异无法归因,先检查策略 / 重算里的"
                             "随机状态或跨调用记忆;归因之前不下任何结论")

    checked: list[str] = []
    for cutoff in selected:
        flag, why = _cancelled_state(cancelled)
        if why:
            return result("error", checked, reason=why)
        if flag:
            return result("cancelled", checked, reason="诊断被取消")
        variant = _make_variant(inputs, cutoff, variant_mode)
        try:
            var_signals = _normalise_signals(recompute(variant))
        except Exception as exc:
            return result("error", checked, reason=f"变体副本上重算抛出异常:{type(exc).__name__}: {exc}")
        diffs = _compare_upto(base1, var_signals, cutoff)
        checked.append(cutoff.isoformat())
        if not diffs:
            continue
        # 有差异时用原输入再复算一次确认 —— 排除重算的跨调用状态
        try:
            confirm = _normalise_signals(recompute(_copies(inputs)))
        except Exception as exc:
            return result("error", checked, reason=f"确认复算抛出异常:{type(exc).__name__}: {exc}")
        if _compare_upto(base1, confirm, None):
            return result("insufficient", checked,
                          reason="复算不稳定 —— 截点上的差异未能确认,不下未来依赖的结论")
        mode_word = "扰动" if variant_mode == "perturb" else "截断"
        return result("changed", checked, len(diffs), diffs[:MAX_SAMPLES],
                      reason=f"截点 {cutoff.isoformat()} 上,{mode_word}截点后的数据改变了截点及之前的信号"
                             f" —— 重算依赖了截点后的数据(原输入二次复算已确认)")
    return result("no_difference_sampled", checked, 0, (),
                  reason=f"检查了 {len(checked)} 个截点(首、中、末有效候选);"
                         f"{'扰动' if variant_mode == 'perturb' else '截断'}截点后的数据未改变截点及之前的信号 —— 采样范围内未见时间不一致")


def _cancelled_state(cancelled: Optional[Callable[[], bool]]) -> tuple[Optional[bool], str]:
    """(是否取消, 原因);``(None, 原因)`` 表示取消检查本身抛了异常。

    🔴 这里接 ``BaseException``:执行器的取消探针抛 ``KeyboardInterrupt`` 是真实用法
    (有人手动中断),诊断进程不该跟着崩 —— 标 ``error`` 说清楚原因就够了。
    """
    if cancelled is None:
        return False, ""
    try:
        return bool(cancelled()), ""
    except BaseException as exc:  # noqa: BLE001
        return None, f"取消检查抛出异常:{type(exc).__name__}: {exc}"


def _select_cutoffs(valid: Sequence[pd.Timestamp]) -> list[pd.Timestamp]:
    """首、中、末有效候选,去重,最多 :data:`MAX_CUTOFFS` 个。"""
    n = len(valid)
    if n <= MAX_CUTOFFS:
        picks: list[pd.Timestamp] = list(valid)
    else:
        picks = [valid[0], valid[n // 2], valid[-1]]
    out: list[pd.Timestamp] = []
    for p in picks:
        if p not in out:
            out.append(p)
    return out


def _copies(inputs: Mapping[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    """交给重算回调的一律是副本 —— 回调就算想改也改不到原输入。"""
    return {code: df.copy() for code, df in inputs.items()}


def _make_variant(inputs: Mapping[str, pd.DataFrame], cutoff: pd.Timestamp,
                  mode: str) -> dict[str, pd.DataFrame]:
    """截点之后的行:``truncate`` 删掉,``perturb`` 乘逐列固定因子(只动数值列)。"""
    out: dict[str, pd.DataFrame] = {}
    for code, df in inputs.items():
        copy = df.copy()
        if mode == "truncate":
            out[code] = copy[copy.index <= cutoff]
            continue
        mask = copy.index > cutoff
        if mask.any():
            for i, col in enumerate(copy.columns):
                ser = copy[col]
                if pd.api.types.is_numeric_dtype(ser) or pd.api.types.is_bool_dtype(ser):
                    num = pd.to_numeric(ser, errors="coerce").astype(float)
                    factor = 1.0 + _PERTURB_BASE + _PERTURB_STEP * (i % 5)
                    copy[col] = num.mask(mask, num * factor)
        out[code] = copy
    return out


def _normalise_signals(signals: Any) -> dict[str, pd.Series]:
    """回调返回值 → {代码: float Series}。契约是数值特征与信号;非数值一律 coerce 成 NaN。"""
    if not isinstance(signals, Mapping):
        raise TypeError(f"重算必须返回 代码 → Series 的 Mapping,收到 {type(signals).__name__}")
    out: dict[str, pd.Series] = {}
    for code, s in signals.items():
        ser = s if isinstance(s, pd.Series) else pd.Series(s)
        out[str(code)] = pd.to_numeric(ser, errors="coerce").astype(float)
    return out


def _num(v: float) -> Optional[float]:
    f = float(v)
    return None if (math.isnan(f) or math.isinf(f)) else f


def _compare_upto(base: Mapping[str, pd.Series], var: Mapping[str, pd.Series],
                  cutoff: Optional[pd.Timestamp]) -> list[dict[str, Any]]:
    """≤ 截点(``cutoff=None`` 为全部日期)上不相等的单元格样本。

    空值与空值相等(``equal_nan=True``);一侧缺整个代码的信号按"信号消失"逐日计差异,
    不静默跳过 —— 少给信号也是变了。
    """
    diffs: list[dict[str, Any]] = []
    for code in sorted(set(base) | set(var)):
        b = base.get(code)
        v = var.get(code)
        if b is None:
            b = pd.Series(dtype=float, index=pd.DatetimeIndex([]))
        if v is None:
            v = pd.Series(dtype=float, index=pd.DatetimeIndex([]))
        idx = b.index.union(v.index)
        if cutoff is not None and len(idx):
            idx = idx[idx <= cutoff]
        if not len(idx):
            continue
        bvals = b.reindex(idx).to_numpy(dtype=float)
        vvals = v.reindex(idx).to_numpy(dtype=float)
        base_present = idx.isin(b.index)
        variant_present = idx.isin(v.index)
        bad = (base_present != variant_present) | ~np.isclose(bvals, vvals, rtol=RTOL, atol=ATOL, equal_nan=True)
        for i in np.nonzero(bad)[0]:
            diffs.append({"code": code, "date": idx[i].isoformat(),
                          "baseline": _num(bvals[i]), "variant": _num(vvals[i]),
                          "baseline_present": bool(base_present[i]), "variant_present": bool(variant_present[i])})
    return diffs

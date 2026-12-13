"""映射层:四度空间计算型端点(tpo_profile)。约定同 mappers.py / mappers_shortline.py。

- 价格按标的单位(指数点 / 个股元)原样入证据;覆盖率按小数;一个读数一条证据,期间是那一天。
- calc 的 profile status ≠ ok(只有 1 根 K 线 / 输入非法)→ failed + 诚实原因,不拿空网格冒充结果。
- 网格 / POC / VA / IB / HVN / LVN / 缺口的完整结构进 extra.result,视图层照它画图;证据只放单值读数。
- 方向读数(条件命中率,calc/SPEC.md §2e)进 extra.direction + 证据句:窗口、最少样本与各条件样本数写明;
  取不到 → extra.direction_error 写明原因 + degraded,不拿 0 冒充。IB 口径(分钟档 30 分钟 /
  日周月档首根 K 线高低)进 extra.ib_basis 与证据句。
- 当天没收盘 → _Acc.finish 插 _UNSETTLED(数字收盘前还会变,本次结果不缓存)。"""
from __future__ import annotations

import os
import sys
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources.mappers import empty  # noqa: E402
from sources.mappers_shortline import _Acc  # noqa: E402

_MULTI_LABEL = {"day": "日", "week": "周", "month": "月"}   # 日 / 周 / 月档的证据句叫法


def _gap_rows(gaps: list) -> int:
    return sum(int(g.get("to_idx", 0)) - int(g.get("from_idx", 0)) + 1 for g in gaps)


def _bar_phrase(result: dict, ctx: dict) -> str:
    """K 线来源一句:分钟档 = 当日分钟线(不复权);日 / 周 / 月档 = 窗口跨期合成(前复权)。"""
    period = str(result.get("period") or "")
    if period in _MULTI_LABEL:
        w = result.get("window") or {}
        return (f"{w.get('first')}..{w.get('last')} {ctx.get('symbol')} 的 {_MULTI_LABEL[period]} K 线"
                f"(前复权,共 {result.get('bars')} 根,跨期合成剖面)")
    return f"{result.get('day')} {ctx.get('symbol')} 的 {period} 分钟 K 线(不复权,当日 {result.get('bars')} 根)"


def _dist_phrase(result: dict) -> str:
    """分布口径一句:日 / 周 / 月档 IB = 首根 K 线高低,分钟档 IB = 自首根 30 分钟。"""
    if str(result.get("period")) in _MULTI_LABEL:
        return "分布口径 = calc.tpo.tpo_profile(自动桶宽 / 70% 价值区域 / IB = 首根 K 线高低)"
    return "分布口径 = calc.tpo.tpo_profile(自动桶宽 / 70% 价值区域 / IB 30 分钟)"


def _direction_phrase(result: dict) -> str:
    """方向读数一句:条件命中率 + 窗口 / 最少样本 / 各条件样本数;没取到 / 没算出来写明原因,不拿 0 冒充。"""
    d: Optional[dict] = result.get("direction")
    if not d:
        return f"方向读数(条件命中率)没取到:{result.get('direction_error') or '原因没给'} —— 不拿 0 冒充"
    conds = d.get("conditions") or []
    if d.get("status") != "ok" or not conds:
        return f"方向读数(条件命中率)没算出来:{d.get('reason') or '原因没给'} —— 不拿 0 冒充"
    samples = ";".join(f"{c.get('label')} {c.get('samples')}" for c in conds)
    return (f"方向读数 = 条件命中率(条件 + 最新一根是否满足 + 历史同结构日子的次日上涨率 + 样本数;"
            f"窗口 {d.get('first_date')}..{d.get('last_date')},最少样本 {d.get('min_samples')};"
            f"各条件样本数 {samples};算式见 calc/SPEC.md §2e)")


def _ib_note(ib: dict, base: str, high: bool) -> str:
    """IB 两条证据的口径注:分钟档 = 自首根 30 分钟;日 / 周 / 月档 = 首根 K 线高低。"""
    edge = "最高" if high else "最低"
    if ib.get("basis") == "first_bar":
        return f"IB = 首根 K 线的{edge}(日 / 周 / 月档:30 分钟窗口不足一根 K 线);{base}"
    span = f"自首根 {ib.get('first_time') or '?'} 起 {ib.get('minutes') or '?'} 分钟"
    return f"IB 区间({span}){edge};{base}"


def tpo_profile_map(result: dict, ctx: dict) -> dict:
    """四度空间画像:一个读数一条证据;profile 没算出来才 failed,算出来了没收盘标 partial。"""
    if not result:
        return empty("四度空间画像为空")
    day = result["day"]
    prof: dict = result.get("profile") or {}
    if prof.get("status") != "ok":
        return empty(f"四度空间没算出来:{prof.get('reason') or '原因没给'}")
    d: dict = prof.get("details") or {}
    unit = str(prof.get("unit") or result.get("unit") or "")
    poc: dict = d.get("poc") or {}
    va: dict = d.get("value_area") or {}
    ib: dict = d.get("ib") or {}
    dayd: dict = d.get("day") or {}
    multi = str(result.get("period")) in _MULTI_LABEL
    a = _Acc(ctx, day)
    base = f"{_bar_phrase(result, ctx)};{_dist_phrase(result)};{_direction_phrase(result)}"
    a.num("tpo_poc", poc.get("mid"), unit, note=f"POC:字母最多的价格桶的中点;{base}")
    a.num("tpo_vah", va.get("vah"), unit, note=f"价值区域上边界(VAH);{base}")
    a.num("tpo_val", va.get("val"), unit, note=f"价值区域下边界(VAL);{base}")
    a.num("tpo_va_letters", va.get("letters"), "个", note=f"价值区域内的字母个数;{base}")
    a.num("tpo_va_coverage", va.get("coverage"), "小数", note=f"价值区域字母覆盖率 = 区域内字母 ÷ 全部字母;{base}")
    a.num("tpo_ib_high", ib.get("high"), unit, note=_ib_note(ib, base, True))
    a.num("tpo_ib_low", ib.get("low"), unit, note=_ib_note(ib, base, False))
    a.num("tpo_day_high", dayd.get("high"), unit, note=f"{'窗口' if multi else '当日'}最高价;{base}")
    a.num("tpo_day_low", dayd.get("low"), unit, note=f"{'窗口' if multi else '当日'}最低价;{base}")
    a.num("tpo_bucket", d.get("bucket"), unit, note=f"价格桶宽({d.get('bucket_mode') or '?'});{base}")
    a.num("tpo_rows", len(d.get("rows") or []), "行", note=f"TPO 网格行数(价格桶数);{base}")
    a.num("tpo_letters", d.get("total_letters"), "个", note=f"字母总数(每根 K 线按覆盖行数计);{base}")
    a.num("tpo_bars", result.get("bars"), "根",
          note=f"{'窗口内参与计算的 K 线根数(每根一列)' if multi else '当日参与计算的分钟 K 线根数'};{base}")
    a.num("tpo_hvn_rows", len(d.get("hvn_rows") or []), "行", note=f"HVN 行数(字母数 ≥ 均值 × 1.5 的价格桶);{base}")
    a.num("tpo_lvn_rows", len(d.get("lvn_rows") or []), "行", note=f"LVN 行数(0 < 字母数 ≤ 均值 × 0.5 的价格桶);{base}")
    a.num("tpo_gap_rows", _gap_rows(d.get("gaps") or []), "行", note=f"缺口行数(0 字母的连续价格桶段);{base}")
    # 方向读数缺了不静默:degraded 写明原因(信封 partial),分布读数照出
    dirn: Optional[dict] = result.get("direction")
    if not dirn:
        a.degraded.append(f"方向读数(条件命中率)没取到:{result.get('direction_error') or '原因没给'}")
    elif dirn.get("status") != "ok" or not (dirn.get("conditions") or []):
        a.degraded.append(f"方向读数(条件命中率)没算出来:{dirn.get('reason') or '原因没给'}")
    period = str(result.get("period") or "")
    src_note = (f"腾讯{_MULTI_LABEL.get(period, period)} K 线 {result.get('source_url')}"
                if multi else f"腾讯分钟 K 线 {result.get('source_url')}")
    caliber = "日 / 周 / 月默认前复权(qfq)" if multi else "分钟只有不复权"
    extra: dict[str, Any] = {"code": result.get("code"), "day": day, "period": period, "unit": unit,
                             "settled": result.get("settled"),
                             "direction": dirn, "direction_error": result.get("direction_error"),
                             "ib_basis": ib.get("basis"), "result": result,
                             "computation": {"kind": "computed_endpoint", "library": "calc.tpo.tpo_profile + calc.tpo.conditional_up_rate",
                                             "calc_version": result.get("calc_version"),
                                             "params": {"period": period, "day": day, "bucket": "auto",
                                                        "max_rows": 26, "va_pct": 0.7, "ib_minutes": 30,
                                                        "hvn_factor": 1.5, "lvn_factor": 0.5},
                                             "note": f"{src_note};窗口 {result.get('window', {}).get('first')}..{result.get('window', {}).get('last')}"
                                                     f"(最近 {result.get('window', {}).get('bars')} 根);{caliber};口径细节见 calc/SPEC.md §2d / §2e"}}
    return a.finish(bool(result.get("settled")), extra, "四度空间一条证据都没出")
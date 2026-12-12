"""映射层:四度空间计算型端点(tpo_profile)。约定同 mappers.py / mappers_shortline.py。

- 价格按标的单位(指数点 / 个股元)原样入证据;覆盖率按小数;一个读数一条证据,期间是那一天。
- calc 的 profile status ≠ ok(只有 1 根 K 线 / 输入非法)→ failed + 诚实原因,不拿空网格冒充结果。
- 网格 / POC / VA / IB / HVN / LVN / 缺口的完整结构进 extra.result,视图层照它画图;证据只放单值读数。
- 当天没收盘 → _Acc.finish 插 _UNSETTLED(数字收盘前还会变,本次结果不缓存)。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources.mappers import empty  # noqa: E402
from sources.mappers_shortline import _Acc  # noqa: E402


def _gap_rows(gaps: list) -> int:
    return sum(int(g.get("to_idx", 0)) - int(g.get("from_idx", 0)) + 1 for g in gaps)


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
    a = _Acc(ctx, day)
    base = (f"{day} {ctx.get('symbol')} 的 {result.get('period')} 分钟 K 线(不复权,当日 {result.get('bars')} 根);"
            f"分布口径 = calc.tpo.tpo_profile(自动桶宽 / 70% 价值区域 / IB 30 分钟)")
    a.num("tpo_poc", poc.get("mid"), unit, note=f"POC:字母最多的价格桶的中点;{base}")
    a.num("tpo_vah", va.get("vah"), unit, note=f"价值区域上边界(VAH);{base}")
    a.num("tpo_val", va.get("val"), unit, note=f"价值区域下边界(VAL);{base}")
    a.num("tpo_va_letters", va.get("letters"), "个", note=f"价值区域内的字母个数;{base}")
    a.num("tpo_va_coverage", va.get("coverage"), "小数", note=f"价值区域字母覆盖率 = 区域内字母 ÷ 全部字母;{base}")
    a.num("tpo_ib_high", ib.get("high"), unit, note=f"IB 区间(自首根 {ib.get('first_time') or '?'} 起 {ib.get('minutes') or '?'} 分钟)最高;{base}")
    a.num("tpo_ib_low", ib.get("low"), unit, note=f"IB 区间最低;{base}")
    a.num("tpo_day_high", dayd.get("high"), unit, note=f"当日分钟最高价;{base}")
    a.num("tpo_day_low", dayd.get("low"), unit, note=f"当日分钟最低价;{base}")
    a.num("tpo_bucket", d.get("bucket"), unit, note=f"价格桶宽({d.get('bucket_mode') or '?'});{base}")
    a.num("tpo_rows", len(d.get("rows") or []), "行", note=f"TPO 网格行数(价格桶数);{base}")
    a.num("tpo_letters", d.get("total_letters"), "个", note=f"字母总数(每根 K 线按覆盖行数计);{base}")
    a.num("tpo_bars", result.get("bars"), "根", note=f"当日参与计算的分钟 K 线根数;{base}")
    a.num("tpo_hvn_rows", len(d.get("hvn_rows") or []), "行", note=f"HVN 行数(字母数 ≥ 均值 × 1.5 的价格桶);{base}")
    a.num("tpo_lvn_rows", len(d.get("lvn_rows") or []), "行", note=f"LVN 行数(0 < 字母数 ≤ 均值 × 0.5 的价格桶);{base}")
    a.num("tpo_gap_rows", _gap_rows(d.get("gaps") or []), "行", note=f"缺口行数(0 字母的连续价格桶段);{base}")
    extra = {"code": result.get("code"), "day": day, "period": result.get("period"), "unit": unit,
             "settled": result.get("settled"), "result": result,
             "computation": {"kind": "computed_endpoint", "library": "calc.tpo.tpo_profile",
                             "calc_version": result.get("calc_version"),
                             "params": {"period": result.get("period"), "day": day, "bucket": "auto",
                                        "max_rows": 26, "va_pct": 0.7, "ib_minutes": 30,
                                        "hvn_factor": 1.5, "lvn_factor": 0.5},
                             "note": f"腾讯分钟 K 线 {result.get('source_url')};窗口 {result.get('window', {}).get('first')}..{result.get('window', {}).get('last')}(最近 {result.get('window', {}).get('bars')} 根);分钟只有不复权;口径细节见 calc/SPEC.md §2d"}}
    return a.finish(bool(result.get("settled")), extra, "四度空间一条证据都没出")
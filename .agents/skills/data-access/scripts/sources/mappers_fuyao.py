"""映射层:同花顺金融数据 API(扶摇)短线端点(cn_fuyao_limit_up_pool / cn_fuyao_limit_break_pool / cn_fuyao_limit_down_pool /
cn_fuyao_ladder_matrix / cn_fuyao_limit_up_statistics / cn_fuyao_abnormal_monitor)。约定同 mappers_shortline:

- 比例一律按**小数**入证据(unit「小数」),涨跌幅按 **%**(源已乘 100 的原值),金额按**元**;
- 同一天多条同名证据靠 record_key 区分(代码 / 板位档位 / 行序号);
- null = 未披露 → 该条证据不记(不补零);已收盘 → ok,没收盘 → partial(取数服务不缓存 partial);
- 归一化与全量行在 extra.result,文字版在 extra.text;署名「按同花顺金融数据 API」写进 note 与 source_note。
"""
from __future__ import annotations

import os
import sys
from datetime import datetime
from math import isfinite

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources.mappers import empty  # noqa: E402
from common import TZ_SH  # noqa: E402
from sources.mappers_shortline import _Acc  # noqa: E402
from sources.shortline_fuyao import (render_abnormal_monitor, render_ladder, render_limit_break_pool,  # noqa: E402
                                     render_limit_down_pool, render_limit_up_pool, render_statistics)


def _comp(fn: str, params: dict) -> dict:
    return {"kind": "computed_endpoint", "library": f"sources.{fn}", "params": params,
            "note": "取数层确定性计算(非 calc DAG);数据来自同花顺金融数据 API(扶摇,官方 REST),字段按源原样、单位不换算"}


def _note(result: dict) -> str:
    return str(result.get("source_note") or "同花顺金融数据 API(扶摇)")


def fuyao_daily_batch_map(result: dict, ctx: dict) -> dict:
    acc = _Acc(ctx, result["end"])
    expected = set(result["requested"])
    bars: dict[str, dict[str, float]] = {}
    seen: set[str] = set()
    for group in result["item"]:
        if not isinstance(group, dict) or not isinstance(group.get("thscode"), str):
            continue
        code = group["thscode"]
        if code in seen or code not in expected:
            bars.pop(code, None)
            continue
        seen.add(code)
        values: dict[str, float] = {}
        for row in group.get("item") or []:
            if not isinstance(row, dict):
                continue
            stamp, close, volume = row.get("date_ms"), row.get("close_price"), row.get("volume")
            if type(stamp) is not int or not 0 <= stamp < 4_500_000_000_000:
                continue
            if not isinstance(close, (int, float)) or isinstance(close, bool) or not isfinite(close) or close <= 0:
                continue
            if not isinstance(volume, (int, float)) or isinstance(volume, bool) or not isfinite(volume) or volume <= 0:
                continue
            day = datetime.fromtimestamp(stamp / 1000, TZ_SH).date().isoformat()
            if not result["start"] <= day <= result["end"]:
                continue
            if day in values:
                values.clear()
                break
            values[day] = close
        if values:
            bars[code] = values
    for code, values in bars.items():
        acc.num("daily_bar_count", len(values), "条", key=code, note="同花顺金融数据 API，前复权有成交日线")
    for code in sorted(expected - set(bars)):
        acc.missing.append({"field": "daily_bar_count", "period": result["end"], "reason": f"{code} 没有有效日线"})
    return acc.finish(True, {"bars": bars, "source_note": "同花顺金融数据 API·前复权日线"}, "批量日线没有可用记录")


def fuyao_limit_up_pool_map(result: dict, ctx: dict) -> dict:
    if not result:
        return empty("扶摇涨停池结果为空")
    day = result["date"]
    a = _Acc(ctx, day)
    rows: list = result.get("rows") or []
    note = _note(result)
    n2 = sum(1 for r in rows if isinstance(r.get("boards"), int) and r["boards"] >= 2)
    nr = sum(1 for r in rows if r.get("reason"))
    seal = [r["seal_money"] for r in rows if isinstance(r.get("seal_money"), (int, float))]
    a.num("limit_up_count", len(rows), "只", note=f"{day} 涨停池只数(含全部连板);{note}")
    a.num("limit_up_consec_count", n2, "只", note=f"{day} 连板 ≥2 的只数;{note}")
    a.num("limit_up_reason_coverage", nr, "只", note=f"{day} 带涨停原因串的只数;{note}")
    a.num("limit_up_seal_money_total", sum(seal) if seal else None, "元", note=f"{day} 涨停池封单额合计(未披露的不计入);{note}")
    for r in rows:
        k = r.get("code") or None
        a.text("limit_up_name", r.get("name"), key=k, note=note)
        a.num("limit_up_ret", r.get("ret"), "%", key=k, note=note)
        a.num("limit_up_boards", r.get("boards"), "板", key=k, note=note)
        a.text("limit_up_time", r.get("seal_time"), key=k, note=note)
        a.text("limit_up_reason", r.get("reason"), key=k, note=note)
        a.num("limit_up_seal_money", r.get("seal_money"), "元", key=k, note=note)
    extra = {"date": day, "settled": result.get("settled"), "text": render_limit_up_pool(result), "result": result,
             "computation": _comp("shortline_fuyao", {"date": day}), "source_note": note}
    return a.finish(bool(result.get("settled")), extra, f"{day} 涨停池没有可记的数")


def fuyao_limit_break_pool_map(result: dict, ctx: dict) -> dict:
    if not result:
        return empty("扶摇炸板池结果为空")
    day = result["date"]
    a = _Acc(ctx, day)
    rows: list = result.get("rows") or []
    note = _note(result)
    opens = [r["open_times"] for r in rows if isinstance(r.get("open_times"), int)]
    a.num("limit_break_count", len(rows), "只", note=f"{day} 炸板池只数;{note}")
    a.num("limit_break_open_times_total", sum(opens) if opens else None, "次", note=f"{day} 炸板池开板次数合计;{note}")
    for r in rows:
        k = r.get("code") or None
        a.text("limit_break_name", r.get("name"), key=k, note=note)
        a.num("limit_break_ret", r.get("ret"), "%", key=k, note=note)
        a.num("limit_break_open_times", r.get("open_times"), "次", key=k, note=note)
        a.num("limit_break_turnover_rate", r.get("turnover_rate"), "%", key=k, note=note)
        a.num("limit_break_turnover", r.get("turnover"), "元", key=k, note=note)
    extra = {"date": day, "settled": result.get("settled"), "text": render_limit_break_pool(result), "result": result,
             "computation": _comp("shortline_fuyao", {"date": day}), "source_note": note}
    return a.finish(bool(result.get("settled")), extra, f"{day} 炸板池没有可记的数")


def fuyao_limit_down_pool_map(result: dict, ctx: dict) -> dict:
    if not result:
        return empty("扶摇跌停池结果为空")
    day = result["date"]
    a = _Acc(ctx, day)
    rows: list = result.get("rows") or []
    note = _note(result)
    a.num("limit_down_count", len(rows), "只", note=f"{day} 跌停池只数;{note}")
    for r in rows:
        k = r.get("code") or None
        a.text("limit_down_name", r.get("name"), key=k, note=note)
        a.num("limit_down_ret", r.get("ret"), "%", key=k, note=note)
        a.text("limit_down_first_time", r.get("first_limit_time"), key=k, note=note)
        a.text("limit_down_last_time", r.get("last_limit_time"), key=k, note=note)
        a.num("limit_down_turnover_rate", r.get("turnover_rate"), "%", key=k, note=note)
    extra = {"date": day, "settled": result.get("settled"), "text": render_limit_down_pool(result), "result": result,
             "computation": _comp("shortline_fuyao", {"date": day}), "source_note": note}
    return a.finish(bool(result.get("settled")), extra, f"{day} 跌停池没有可记的数")


def fuyao_ladder_map(result: dict, ctx: dict) -> dict:
    if not result:
        return empty("扶摇连板天梯结果为空")
    day = result.get("date") or ""
    a = _Acc(ctx, day)
    note = _note(result)
    days: list = result.get("days") or []
    if not result.get("available") or not days:
        return empty(f"连板天梯没有交易日:{result.get('reason') or '结果为空'}")
    for d in days:
        pd = d["date"]
        boards: dict = d.get("boards") or {}
        total = sum(len(v) for v in boards.values())
        mx = max((n for n, v in boards.items() if v), default=0)
        a.num("ladder_board_count", total, "只", period=pd, note=f"{pd} 天梯合计只数(每板位 ≤4 只);{note}")
        a.num("ladder_max_board", mx, "板", period=pd, note=f"{pd} 最高连板;{note}")
        for n, v in sorted(boards.items()):
            a.num("ladder_level_count", len(v), "只", period=pd, key=f"{n}板", note=note)
    extra = {"date": day, "settled": result.get("settled"), "window": result.get("window"), "text": render_ladder(result),
             "result": result, "computation": _comp("shortline_fuyao", {}), "source_note": note}
    return a.finish(bool(result.get("settled")), extra, "天梯没有可记的数")


def fuyao_statistics_map(result: dict, ctx: dict) -> dict:
    if not result:
        return empty("扶摇涨停统计结果为空")
    day = result["date"]
    a = _Acc(ctx, day)
    note = _note(result)
    if a.block("statistics", result):
        a.num("seal_rate", result.get("seal_rate"), "小数", note=f"{day} 封板率(未披露时不记);{note}")
        a.num("limit_up_touched_count", result.get("touched_count"), "家", note=f"{day} 触板汇总基数;{note}")
        a.num("limit_up_count", result.get("limit_up_count"), "家", note=f"{day} 封板汇总家数;{note}")
        a.num("limit_up_open_count", result.get("open_count"), "家", note=f"{day} 涨停打开家数;{note}")
        for lv, b in (result.get("page_boards") or {}).items():
            a.num("page_board_count", b.get("count"), "家", key=lv, note=note)
            a.num("promotion_rate", b.get("promotion_rate"), "小数", key=lv, note=f"{lv} 档晋级率(one 档为 null 不记);{note}")
        for n, c in (result.get("exact_boards") or {}).items():
            a.num("exact_board_count", c, "家", key=f"{n}板", note=note)
    extra = {"date": day, "settled": result.get("settled"), "trade_date": result.get("trade_date"),
             "text": render_statistics(result), "result": result,
             "computation": _comp("shortline_fuyao", {"date": day}), "source_note": note}
    return a.finish(bool(result.get("settled")), extra, f"{day} 涨停统计没有可记的数")


def fuyao_abnormal_monitor_map(result: dict, ctx: dict) -> dict:
    if not result:
        return empty("扶摇异动监控结果为空")
    day = result.get("date") or ""
    a = _Acc(ctx, day)
    rows: list = result.get("rows") or []
    note = _note(result)
    a.num("abnormal_monitor_count", len(rows), "只",
          note=f"第 {result.get('page')} 页本条数(共 {result.get('total') if result.get('total') is not None else '未披露'});"
               f"代码 / 名称未披露的行按行序号记,不编代码;{note}")
    for r in rows:
        k = r.get("code") or f"#{r.get('seq')}"
        a.text("abnormal_monitor_name", r.get("name"), key=k, note=note)
        a.text("abnormal_monitor_label", r.get("monitor_label"), key=k, note=note)
        a.num("abnormal_monitor_type", r.get("monitor_type"), "类型码", key=k, note="1/2=严重异动,其它=重点监控")
        a.text("abnormal_monitor_start", r.get("start"), key=k, note=note)
        a.text("abnormal_monitor_end", r.get("end"), key=k, note=note)
    extra = {"date": day, "settled": result.get("settled"), "state": result.get("state"), "text": render_abnormal_monitor(result),
             "result": result, "computation": _comp("shortline_fuyao", {"state": result.get("state"), "page": result.get("page")}),
             "source_note": note}
    return a.finish(bool(result.get("settled")), extra, "异动监控没有可记的数")

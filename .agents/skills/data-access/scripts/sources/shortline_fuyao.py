"""同花顺金融数据 API(扶摇)短线六件:涨停池 / 炸板池 / 跌停池 / 连板天梯 / 涨停统计 / 异动监控。

- 日期一律过 `shortline.review_day`:未来 / 非交易日当场拒,不产出「涨停 0 家」这类假数;
  settled 跟 `shortline.is_settled`(没收盘 → 映射层 partial,取数服务不缓存)。天梯无日期入参,settled 看窗口最后一天。
- 字段归一化对齐短线词汇(code / name / ret / boards / seal_time / …),单位按源原样:
  ret 是百分数原值,seal_money / turnover 单位元,seal_rate / promotion_rate 是小数比例;null = 未披露,不补零,全量行在信封 extra.result。
- 异动监控的 thscode / name 源端可为 null(未披露):原样保留,映射层按 seq 记缺口证据,不编代码。
- key 缺失时 `hithink_fuyao` 抛 RuntimeError;注册表 `auth_env` 守卫先拦(明确 failed,不静默)。
- 署名:对外正文一律「按同花顺金融数据 API」。
"""
from __future__ import annotations

import os
import sys
from datetime import datetime
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import TZ_SH  # noqa: E402
from sources import hithink_fuyao as FY  # noqa: E402
from sources import shortline as S  # noqa: E402

_SRC = "同花顺金融数据 API(扶摇)"
_BOARDS = (("two_board", 2), ("three_board", 3), ("four_board", 4), ("five_board", 5), ("six_board", 6), ("seven_over", 7))
_LEVELS = ("one", "two", "three", "four", "five_plus")


def _ident(x: dict) -> dict:
    """thscode / ticker → code(6 位)+ thscode(带后缀)+ name;其余字段各 builder 自取。"""
    return {"code": str(x.get("ticker") or "")[:6], "thscode": x.get("thscode"), "name": x.get("name") or ""}


def _ms_date(ms: Any) -> Optional[str]:
    """毫秒戳 → Asia/Shanghai 日期(YYYY-MM-DD);None / 坏值给 None,不猜。"""
    try:
        v = int(ms)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return datetime.fromtimestamp(v / 1000, TZ_SH).strftime("%Y-%m-%d")


def build_limit_up_pool(date: Optional[str] = None) -> dict:
    """端点 `cn_fuyao_limit_up_pool`:当天涨停池每只票(价格 / 涨停时间 / 原因 / 连板 / 封单额),翻页取全。"""
    d = S.review_day(date)
    rows = [{**_ident(x), "price": x.get("last_price"), "ret": x.get("price_change_ratio_pct"), "seal_time": x.get("limit_up_time"),
             "reason": x.get("limit_up_reason"), "boards": x.get("continue_day_cnt"), "boards_text": x.get("continue_day_text"),
             "seal_money": x.get("seal_money"), "max_seal_money": x.get("max_seal_money"),
             "is_st": bool(x.get("is_st")), "is_new": bool(x.get("is_new"))} for x in FY.limit_up_pool(date_ms=FY.day_ms(d))]
    return {"date": d, "settled": S.is_settled(d), "available": True, "rows": rows,
            "source_note": f"{_SRC} 涨停池;按同花顺金融数据 API"}


def build_limit_break_pool(date: Optional[str] = None) -> dict:
    """端点 `cn_fuyao_limit_break_pool`:当天炸板池每只票(价格 / 开板次数 / 换手率 / 成交额)。"""
    d = S.review_day(date)
    rows = [{**_ident(x), "price": x.get("last_price"), "ret": x.get("price_change_ratio_pct"), "open_times": x.get("open_times"),
             "turnover_rate": x.get("turnover_ratio_pct"), "turnover": x.get("turnover")} for x in FY.limit_break_pool(date_ms=FY.day_ms(d))]
    return {"date": d, "settled": S.is_settled(d), "available": True, "rows": rows,
            "source_note": f"{_SRC} 炸板池;按同花顺金融数据 API"}


def build_limit_down_pool(date: Optional[str] = None) -> dict:
    """端点 `cn_fuyao_limit_down_pool`:当天跌停池每只票(价格 / 首次与最后跌停时间 / 换手率)。"""
    d = S.review_day(date)
    rows = [{**_ident(x), "price": x.get("last_price"), "ret": x.get("price_change_ratio_pct"),
             "first_limit_time": x.get("first_limit_time"), "last_limit_time": x.get("last_limit_time"),
             "turnover_rate": x.get("turnover_ratio_pct")} for x in FY.limit_down_pool(date_ms=FY.day_ms(d))]
    return {"date": d, "settled": S.is_settled(d), "available": True, "rows": rows,
            "source_note": f"{_SRC} 跌停池;按同花顺金融数据 API"}


def build_ladder_matrix() -> dict:
    """端点 `cn_fuyao_ladder_matrix`:近 30 个交易日连板天梯(日期 × 板位 → 票,每板位 ≤4 只)。无日期入参;
    板位键归一成 int(2..7),日期升序;settled 看窗口最后一天(窗口含未收盘的今天 → partial)。"""
    data = FY.limit_up_ladder()
    win = data.get("window") or {}
    days: list[dict] = []
    for x in data.get("item") or []:
        if not isinstance(x, dict):
            continue
        try:
            day = S.iso(x.get("date"))   # 文档写 yyyyMMdd,线上实测回 YYYY-MM-DD——两种都收,归一成 ISO
        except ValueError:
            continue
        boards = x.get("boards") or {}
        days.append({"date": day,
                     "boards": {n: [{**_ident(s), "boards": s.get("board_num"), "sealed_next": s.get("seal_nextday"), "sign_level": s.get("sign_level")}
                                    for s in (boards.get(k) or []) if isinstance(s, dict)] for k, n in _BOARDS}})
    days.sort(key=lambda x: x["date"])
    window = {"length": win.get("length"), "board_caps": win.get("board_caps")}
    if not days:
        return {"available": False, "reason": "天梯没返回任何交易日", "days": [], "settled": False, "date": None, "window": window}
    return {"available": True, "days": days, "date": days[-1]["date"], "settled": S.is_settled(days[-1]["date"]),
            "window": window, "source_note": f"{_SRC} 连板天梯(近 30 个交易日,每板位 ≤4 只);按同花顺金融数据 API"}


def build_limit_up_statistics(date: Optional[str] = None) -> dict:
    """端点 `cn_fuyao_limit_up_statistics`:当天封板率 / 涨停打开家数 / 页面板数档位(含晋级率)/ 精确连板家数。
    请求带显式 date 并核对返回的 trade_date:对不上 = 场次不明,整块不可用(不拿别天的数冒充)。"""
    d = S.review_day(date)
    data = FY.limit_up_statistics(date=d)
    td = str(data.get("trade_date") or "")
    if td and td != d:
        return {"date": d, "settled": S.is_settled(d), "available": False, "trade_date": td,
                "reason": f"扶摇统计返回的是 {td},不是请求的 {d}"}
    page_boards: dict[str, dict] = {}
    for b in data.get("page_boards") or []:
        if isinstance(b, dict) and str(b.get("board_level")) in _LEVELS:
            page_boards[str(b["board_level"])] = {"count": b.get("stock_count"), "promotion_rate": b.get("promotion_rate")}
    exact: dict[int, Any] = {}
    for b in data.get("exact_boards") or []:
        if isinstance(b, dict) and isinstance(b.get("board_num"), int) and b["board_num"] >= 2:
            exact[b["board_num"]] = b.get("stock_count")
    return {"date": d, "settled": S.is_settled(d), "available": True, "trade_date": td or d,
            "seal_rate": data.get("seal_rate"), "open_count": data.get("open_stock_count"),
            "limit_up_count": data.get("limit_up_stock_count"), "touched_count": data.get("touched_limit_up_stock_count"),
            "page_boards": page_boards, "exact_boards": exact,
            "source_note": f"{_SRC} 涨停强度与晋级统计;按同花顺金融数据 API"}


def build_abnormal_monitor(state: Optional[str] = None, page: Optional[int] = None, size: Optional[int] = None) -> dict:
    """端点 `cn_fuyao_abnormal_monitor`:异动监控名单(current / history,单页 ≤30 条;翻页由调用方给 page)。
    thscode / name 可为 null(源未披露):原样保留。settled:history 名单已定格;current 盘中在变,跟今天收盘与否。"""
    st = state or "current"
    data = FY.abnormal_monitor_list(state=st, page=int(page or 1), size=int(size or 30))
    rows: list[dict] = []
    for i, x in enumerate(data.get("item") or [], start=1):
        if not isinstance(x, dict):
            continue
        ths = str(x.get("thscode") or "").strip()
        rows.append({"seq": i, "thscode": ths or None, "code": (ths.split(".")[0][:6] or None) if ths else None,
                     "name": x.get("name") or None, "start": _ms_date(x.get("start_date_ms")), "end": _ms_date(x.get("end_date_ms")),
                     "monitor_type": x.get("monitor_type"), "monitor_label": x.get("monitor_label")})
    pag = data.get("pagination") or {}
    today = S.today_sh()
    return {"available": True, "state": st, "page": int(page or 1), "rows": rows,
            "total": pag.get("total"), "has_next": bool(pag.get("has_next")),
            "settled": True if st == "history" else S.is_settled(today), "date": today,
            "source_note": f"{_SRC} 异动监控名单(current / history);按同花顺金融数据 API"}


# ---------------------------------------------------------------- 文字版(给模型读,进信封 extra.text)
def render_limit_up_pool(result: dict) -> str:
    rows: list = result.get("rows") or []
    n2 = sum(1 for r in rows if isinstance(r.get("boards"), int) and r["boards"] >= 2)
    nr = sum(1 for r in rows if r.get("reason"))
    lines = [f"{result['date']} 涨停池 {len(rows)} 只(连板 ≥2:{n2};带原因串:{nr})——{_SRC},按同花顺金融数据 API"]
    top = sorted((r for r in rows if isinstance(r.get("seal_money"), (int, float))), key=lambda r: r["seal_money"], reverse=True)[:5]
    for r in top:
        seal = f",封单 {r['seal_money'] / 1e8:.1f} 亿" if isinstance(r.get("seal_money"), (int, float)) else ""
        when = f",涨停 {r['seal_time']}" if r.get("seal_time") else ""
        lines.append(f"  {r['code']} {r['name']} {r.get('boards_text') or ''}{when}{seal}")
    if not rows:
        lines.append("  (当天涨停池为空 —— 已收盘交易日也可能是真实空池;非交易日会在取数时被拒)")
    return "\n".join(lines)


def render_limit_break_pool(result: dict) -> str:
    rows: list = result.get("rows") or []
    lines = [f"{result['date']} 炸板池 {len(rows)} 只 —— {_SRC},按同花顺金融数据 API"]
    for r in sorted(rows, key=lambda r: r.get("open_times") or 0, reverse=True)[:5]:
        tr = f",换手 {r['turnover_rate']}%" if isinstance(r.get("turnover_rate"), (int, float)) else ""
        lines.append(f"  {r['code']} {r['name']} 开板 {r.get('open_times')} 次{tr}")
    if not rows:
        lines.append("  (当天炸板池为空)")
    return "\n".join(lines)


def render_limit_down_pool(result: dict) -> str:
    rows: list = result.get("rows") or []
    lines = [f"{result['date']} 跌停池 {len(rows)} 只 —— {_SRC},按同花顺金融数据 API"]
    for r in rows[:5]:
        when = f",最后跌停 {r['last_limit_time']}" if r.get("last_limit_time") else ""
        lines.append(f"  {r['code']} {r['name']} {r.get('ret')}%{when}")
    if not rows:
        lines.append("  (当天跌停池为空)")
    return "\n".join(lines)


def render_ladder(result: dict) -> str:
    days: list = result.get("days") or []
    if not result.get("available") or not days:
        return f"连板天梯不可用:{result.get('reason') or '结果为空'} —— {_SRC}"
    lines = [f"连板天梯(近 {len(days)} 个交易日,每板位 ≤4 只)——{_SRC},按同花顺金融数据 API"]
    for d in days[-5:]:
        parts = [f"{n} 板 {len(v)} 只" for n, v in sorted(d["boards"].items()) if v]
        mx = max((n for n, v in d["boards"].items() if v), default=0)
        lines.append(f"  {d['date']}:{'、'.join(parts) or '无连板'}(最高 {mx} 板)")
    return "\n".join(lines)


def render_statistics(result: dict) -> str:
    if not result.get("available"):
        return f"{result['date']} 涨停统计不可用:{result.get('reason')} —— {_SRC}"
    sr = result.get("seal_rate")
    lines = [f"{result['date']} 涨停统计 —— {_SRC},按同花顺金融数据 API:"
             f"封板率 {sr if sr is not None else '未披露'};涨停 {result.get('limit_up_count')} 家 / 触板 {result.get('touched_count')} 家 / 打开 {result.get('open_count')} 家"]
    for lv, b in (result.get("page_boards") or {}).items():
        pr = b.get("promotion_rate")
        lines.append(f"  {lv} 档 {b.get('count')} 家" + (f",晋级率 {pr}" if pr is not None else ""))
    ex = "、".join(f"{n} 板 {c} 家" for n, c in sorted((result.get("exact_boards") or {}).items(), reverse=True))
    if ex:
        lines.append(f"  精确连板:{ex}")
    return "\n".join(lines)


def render_abnormal_monitor(result: dict) -> str:
    lines = [f"异动监控({result.get('state')},第 {result.get('page')} 页,共 {result.get('total')} 条)——{_SRC},按同花顺金融数据 API"]
    for r in result.get("rows") or []:
        who = f"{r['code'] or '(代码未披露)'} {r['name'] or ''}".strip()
        label = r.get("monitor_label") or f"monitor_type={r.get('monitor_type')}"
        span = f"{r.get('start') or '?'} ~ {r.get('end') or '至今'}"
        lines.append(f"  {who}:{label}({span})")
    if not result.get("rows"):
        lines.append("  (本页无异动记录)")
    return "\n".join(lines)
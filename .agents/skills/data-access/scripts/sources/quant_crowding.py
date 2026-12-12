"""全市场成交额集中度与拥挤读数（量化研究 MVP 的计算型端点 quant_market_crowding）。

一次通达信盘后包（某交易日沪深北全部证券日线，与 cn_shortline_turnover_top 同源），只算有成交的沪深京 A 股：
- 集中度：成交额前 1% / 5% / 10% 只数占比、HHI、有效只数、Gini；
- 宽度：涨 / 跌 / 平家数、上涨股成交额占比；龙头（成交额前十分位）加权涨跌幅与其余行中位数之差；
- 风格池：国证2000（399303）成分占全市场成交额比例 —— 池取不到不致命，集中度读数照出。
🔴 盘后包没有换手率字段：高换手占比是诚实缺口，不造数、不填 0。
参数预注册在模块常量（P_SHARES / LEADERSHIP_DECILE / STYLE_POOL_CODE）：改参数 = 新版本号，旧快照不回写。
"""
from __future__ import annotations

import math
import os
import statistics
import sys
from typing import Any, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources import astock_ported as P  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources._http import DataNotAvailable  # noqa: E402
from sources.shortline_watch import _TDX_HOUR, _num, is_a_share  # noqa: E402

# ---- 预注册参数（改这里 = 新版本号，旧快照不回写）----
P_SHARES = (0.01, 0.05, 0.1)   # 集中度分位：成交额前 1% / 5% / 10% 只数
LEADERSHIP_DECILE = 0.1        # 龙头 = 成交额前十分位
STYLE_POOL_CODE = "399303"     # 风格池：国证2000
STYLE_POOL_NAME = "国证2000"
STYLE_POOL_PROVIDER = "cni"    # astock_ported._official_index_members 只认 csi / cni；国证指数走 cni（cnindex 官网文件）


def _top_k(n: int, p: float) -> int:
    """前 p 分位的只数 = ceil(n*p)。先 round 到 6 位再取整，抹掉浮点毛刺：
    0.07 这类分位乘大 n 会算出 7.000000000000001，直接 ceil 会多算一只。"""
    return max(1, min(n, math.ceil(round(n * p, 6))))


def _gini(asc: list[float], n: int, total: float) -> float:
    """Gini（按成交额升序，第 i 个从 1 起）：G = (2*Σ i*x_i)/(N*S) − (N+1)/N。"""
    weighted = sum((i + 1) * x for i, x in enumerate(asc))
    return round(2 * weighted / (n * total) - (n + 1) / n, 4)


def _breadth(rows: list[dict[str, Any]], total: float) -> dict[str, Any]:
    """涨跌家数与上涨股成交额占比。前收 ≤ 0 或收盘价没值的行 pct=None：不进 up / down / flat，只进 no_pct。"""
    pcts = [r["pct"] for r in rows if r["pct"] is not None]
    up = sum(1 for v in pcts if v > 0)
    down = sum(1 for v in pcts if v < 0)
    flat = sum(1 for v in pcts if v == 0)
    base = up + down + flat
    return {"up": up, "down": down, "flat": flat, "no_pct": len(rows) - len(pcts),
            "up_share": round(up / base * 100, 2) if base else None,
            "amount_up_share": round(sum(r["amount"] for r in rows if r["pct"] is not None and r["pct"] > 0) / total * 100, 2)}


def _leadership(by_amount: list[dict[str, Any]], k: int) -> dict[str, Any]:
    """龙头（成交额前 k 只）成交额加权涨跌幅 − 其余行涨跌幅中位数，单位百分点。
    两侧任一侧没有涨跌幅已知的行 → value=None + note，不拿 0 或另一侧冒充。"""
    n_total = len(by_amount)
    known_top = [(r["amount"], r["pct"]) for r in by_amount[:k] if r["pct"] is not None]
    known_rest = sorted(r["pct"] for r in by_amount[k:] if r["pct"] is not None)
    if not known_top:
        return {"value": None, "top_n": k, "rest_n": n_total - k, "note": f"成交额前 {k} 只里没有涨跌幅已知的行，龙头加权涨跌幅算不出"}
    if not known_rest:
        return {"value": None, "top_n": k, "rest_n": n_total - k, "note": f"其余 {n_total - k} 只里没有涨跌幅已知的行，中位数算不出"}
    weighted = sum(a * p for a, p in known_top) / sum(a for a, _ in known_top)
    return {"value": round((weighted - statistics.median(known_rest)) * 100, 2), "top_n": k, "rest_n": n_total - k, "note": None}


def _pool(rows: list[dict[str, Any]], total: float) -> dict[str, Any]:
    """风格池（国证2000）成分占全市场成交额比例。池取不到不致命：available=False + 原因，集中度读数照出。"""
    base: dict[str, Any] = {"index_code": STYLE_POOL_CODE, "index_name": STYLE_POOL_NAME, "available": True,
                            "members": None, "matched": None, "amount_share": None, "reason": None}
    try:
        members = P.index_constituents(STYLE_POOL_CODE, provider=STYLE_POOL_PROVIDER)
        codes = {str(c) for c in members["code"]}
        matched = codes & {r["code"] for r in rows}
        base.update({"members": len(codes), "matched": len(matched),
                     "amount_share": round(sum(r["amount"] for r in rows if r["code"] in matched) / total * 100, 2)})
    except Exception as exc:  # noqa: BLE001
        base.update({"available": False, "reason": str(exc)[:120]})
    return base


def build_market_crowding(date: Optional[str] = None) -> dict:
    """某交易日沪深京 A 股全市场成交额集中度与拥挤读数（通达信盘后包）。
    不给日期 = 最近一个盘后包已发布的交易日；当天 17 点前不取当天。"""
    if date:
        day = S.review_day(date)
        n = S.now_sh()
        if day == S.today_sh() and n.hour < _TDX_HOUR:
            raise DataNotAvailable(f"{day} 的通达信盘后包 {_TDX_HOUR} 点后才发布")
    else:
        from sources.astock_defaults import latest_trading_day
        day = latest_trading_day(_TDX_HOUR)
    frame = P.tdx_daily_package(day)
    dates = {str(x) for x in frame["date"].unique()}
    if dates != {day}:
        raise DataNotAvailable(f"通达信盘后包的日期是 {sorted(dates)}，不是 {day}")
    rows: list[dict[str, Any]] = []
    for rec in frame.to_dict("records"):
        if not is_a_share(rec.get("market"), rec.get("code")):
            continue
        amount = _num(rec.get("amount"))
        if amount is None or amount <= 0:
            continue
        close, prev = _num(rec.get("close")), _num(rec.get("prev_close"))
        pct = close / prev - 1 if close is not None and prev is not None and prev > 0 else None
        rows.append({"code": str(rec["code"]), "amount": amount, "pct": pct})
    if not rows:
        raise DataNotAvailable(f"{day} 通达信盘后包里没有 A 股成交记录")
    n_total = len(rows)
    total = sum(r["amount"] for r in rows)
    by_amount = sorted(rows, key=lambda r: -r["amount"])
    top_share = {f"p{int(round(p * 100))}": round(sum(r["amount"] for r in by_amount[:_top_k(n_total, p)]) / total * 100, 2) for p in P_SHARES}
    hhi = sum((r["amount"] / total) ** 2 for r in rows)
    return {"date": day, "source_url": str(frame["source_url"].iloc[0]), "total_traded": n_total, "total_amount": round(total, 2),
            "top_share": top_share, "hhi": round(hhi, 6), "effective_n": round(1 / hhi, 1),
            "gini": _gini(sorted(r["amount"] for r in rows), n_total, total),
            "breadth": _breadth(rows, total),
            "leadership_spread": _leadership(by_amount, _top_k(n_total, LEADERSHIP_DECILE)),
            "pool": _pool(rows, total)}
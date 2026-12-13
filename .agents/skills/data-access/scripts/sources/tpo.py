"""四度空间(TPO / Market Profile)计算型端点 tpo_profile:腾讯 K 线 → calc.tpo.tpo_profile + conditional_up_rate。

- 分钟档 period ∈ m1 / m5 / m15 / m30 / m60(预注册在 PERIODS;腾讯分钟线只有不复权、最多最近 320 根,
  m5 一天 48 根 ≈ 6.7 个交易日 —— 窗口外的日子如实报缺口,不造数)。
- 日 / 周 / 月档 period ∈ day / week / month:腾讯日周月 K 线(默认前复权 qfq、最多最近 640 根)→
  每根 K 线一列的跨期合成剖面(calc.tpo.tpo_profile period=day/week/month;周 / 月档 time 传该周期首日日期)。
  settled 口径:末根(最新一期)的周期末日 < 今天 = 收完;末根就是当期(日档当天 / 本周 / 本月还没走完)=
  未收完(半天 / 半根),数字还会变。日档即「最后一根日期 < 今天收完、== 今天未收完」。
- day 不给 = 分钟档取分钟数据里最新的交易日(盘中也认,settled 由当日最后一根的时间定:≥ 15:00 才算收完);
  日 / 周 / 月档取窗口末根。day 给了就校验:未来 → ValueError,非交易日 / 不在窗口 → DataNotAvailable
  (原因写清,不写 0);日 / 周 / 月档按周期覆盖范围认(周档认周一..周日、月档认 1 号..月末,
  剖面仍是整个窗口的跨期合成,day 是锚定日)。
- 方向读数(条件命中率):每个档位都另取日 K(最近 DIRECTION_KLINE_COUNT 根)算
  calc.tpo.conditional_up_rate —— 条件 + 最新一根是否满足 + 历史同结构日子的次日上涨率 + 样本数;
  取不到 / 解析失败 → direction=None + direction_error 写明原因;calc status ≠ ok → 信封原样带出,
  都不拿 0 冒充。方向读数固定按日 K 算,与分布档位无关。
- 单位按标的:指数报「点」、个股 / ETF 报「元」(mappers_astock._cn_price_unit,与日线证据同口径)。
- 分布本身全部交给 calc.tpo(桶宽 / POC / 价值区域 / IB / HVN / LVN / 缺口都是 calc 的确定性口径,
  改口径 = 改 calc 版本);本模块只取数、选日、拼 bars。
🔴 不支持北交所(腾讯 K 线为空,tencent_kline 自己抛)。"""
from __future__ import annotations

import os
import sys
from datetime import date, timedelta
from typing import Any, Optional, Tuple

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(_HERE))                       # scripts/(sources.* 的包根)
_ROOT = os.path.abspath(os.path.join(_HERE, "..", "..", "..", "..", ".."))  # 仓库根(calc 包所在)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)
from calc import tpo as TPO  # noqa: E402
from calc.formulas import CALC_VERSION  # noqa: E402
from sources import astock_ported as P  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources._http import DataNotAvailable  # noqa: E402
from sources.mappers_astock import _cn_price_unit  # noqa: E402

PERIODS = ("m1", "m5", "m15", "m30", "m60", "day", "week", "month")   # 分钟档 + 日 / 周 / 月档;改这里 = 新版本号,旧快照不回写
MINUTE_PERIODS = ("m1", "m5", "m15", "m30", "m60")   # 腾讯分钟档
MULTI_PERIODS = ("day", "week", "month")             # 腾讯日 / 周 / 月档(跨期合成剖面)
KLINE_COUNT = 320                  # 腾讯分钟线上限(与 tencent_kline 默认一致)
MULTI_KLINE_COUNT = 640            # 腾讯日 / 周 / 月上限
DIRECTION_KLINE_COUNT = 160        # 方向读数的日 K 窗口(conditional_up_rate 默认 lookback=120,留余量)
_CLOSE_HM = "15:00"                # 当日最后一根 ≥ 这个时间才算收完(A 股 15:00 收盘)


def _period_span(period: str, start: str) -> Tuple[str, str]:
    """一根 K 线覆盖的日历范围(含首含尾):日档 = 当天;周档 = 首日..+6 天;月档 = 1 号..月末。"""
    d = date.fromisoformat(start)
    if period == "week":
        return start, (d + timedelta(days=6)).isoformat()
    if period == "month":
        nxt = (d.replace(day=28) + timedelta(days=4)).replace(day=1)   # 下月 1 号
        return start, (nxt - timedelta(days=1)).isoformat()
    return start, start


def _pick_period(dates: list, period: str, want: str) -> Optional[str]:
    """锚定日落在哪一期的覆盖范围里(日档精确匹配;周 / 月档按周期范围认);都不在 → None。"""
    for d in dates:
        lo, hi = _period_span(period, d)
        if lo <= want <= hi:
            return d
    return None


def _multi_settled(last_date: str, period: str) -> bool:
    """日 / 周 / 月档收没收完:末根周期的末日 < 今天 → 收完;末根就是当期 → 半天 / 半根,未收完。"""
    return _period_span(period, last_date)[1] < S.today_sh()


def _direction_block(code: str) -> Tuple[Optional[dict], Optional[str]]:
    """条件命中率方向读数:日 K(最近 DIRECTION_KLINE_COUNT 根)→ calc.tpo.conditional_up_rate。

    返回 (direction, direction_error):取数 / 解析失败 → (None, 原因),不拿 0 冒充;
    calc 的 status ≠ ok(根数不足等)→ 信封原样带出(reason 写明),conditions 为空由页面如实报空。
    details 摊平到顶层(conditions / lookback / min_samples / bars / first_date / last_date),
    照页面 DirectionReadCard 的契约。"""
    try:
        frame = P.tencent_kline(code, period="day", count=DIRECTION_KLINE_COUNT)
    except Exception as exc:   # 限流 / 北交所 / 格式变了:方向读数缺了就缺了,写明原因,不挡分布
        return None, f"日 K 线没取到({type(exc).__name__}): {exc}"
    if frame is None or frame.empty:
        return None, "日 K 线为空"
    try:
        bars = [{"date": str(r["date"]), "open": float(r["open"]), "high": float(r["high"]),
                 "low": float(r["low"]), "close": float(r["close"])} for r in frame.to_dict("records")]
    except (KeyError, ValueError, TypeError) as exc:
        return None, f"日 K 线解析失败:{exc}"
    out = TPO.conditional_up_rate(bars)
    flat: dict = dict(out)
    flat.update(out.get("details") or {})
    return flat, None


def build_tpo_profile(code: str, day: Optional[str] = None, period: str = "m5") -> dict:
    """某标的的四度空间画像:分钟档 = 某交易日的日内分布;日 / 周 / 月档 = 跨期合成剖面。

    返回 {code, symbol_input, day, period, unit, settled, bars, window, profile, direction,
    direction_error, source_url, calc_version}。profile 是 calc.tpo.tpo_profile 的完整信封
    (status / value / unit / reason / details);direction 是 calc.tpo.conditional_up_rate 的信封
    (details 摊平到顶层),取不到时 direction=None + direction_error 写明原因。
    status ≠ ok 由映射层如实转缺口,这里不吞。"""
    period = str(period or "").lower()
    if period not in PERIODS:
        raise ValueError(f"period 只能是 {' / '.join(PERIODS)}(分钟档 + 日 / 周 / 月档),收到 {period!r}")
    if period in MULTI_PERIODS:
        result = _build_multi(code, day, period)
    else:
        result = _build_intraday(code, day, period)
    direction, direction_error = _direction_block(code)
    result["direction"] = direction
    result["direction_error"] = direction_error
    return result


def _build_intraday(code: str, day: Optional[str], period: str) -> dict:
    """分钟档:腾讯分钟线(不复权,最近 320 根)→ 选一天 → tpo_profile(period="intraday")。"""
    frame = P.tencent_kline(code, period=period, count=KLINE_COUNT)
    if frame is None or frame.empty:
        raise DataNotAvailable(f"{code} 没有 {period} 分钟 K 线")
    recs: list = frame.to_dict("records")
    by_day: dict = {}
    for r in recs:
        by_day.setdefault(str(r["datetime"])[:10], []).append(r)
    days = sorted(by_day)
    if day:
        want = S.review_day(day)   # 未来 → ValueError;非交易日 → DataNotAvailable
        if want not in by_day:
            raise DataNotAvailable(
                f"{want} 不在腾讯分钟线窗口里:{period} 分钟线只给最近 {len(recs)} 根,覆盖 {days[0]}..{days[-1]}")
        chosen, rows = want, by_day[want]
    else:
        chosen, rows = days[-1], by_day[days[-1]]   # 最新的有分钟数据的一天(盘中半天也认,settled 另判)
    symbol = str(frame["code"].iloc[0])
    last_hm = str(rows[-1]["datetime"])[11:16]
    settled = chosen < S.today_sh() or last_hm >= _CLOSE_HM
    bars = [{"time": str(r["datetime"]), "high": float(r["high"]), "low": float(r["low"])} for r in rows]
    unit = _cn_price_unit(symbol)
    return {"code": symbol, "symbol_input": str(code), "day": chosen, "period": period, "unit": unit,
            "settled": settled, "bars": len(rows),
            "window": {"first": days[0], "last": days[-1], "bars": len(recs)},
            "profile": TPO.tpo_profile(bars, unit),
            "source_url": str(frame["source_url"].iloc[0]), "calc_version": CALC_VERSION}


def _build_multi(code: str, day: Optional[str], period: str) -> dict:
    """日 / 周 / 月档:腾讯日周月 K 线(默认前复权,最近 640 根)→ 跨期合成剖面(tPO 每根一列)。

    settled 口径见 _multi_settled;day 给了就校验并当锚定日(周 / 月档按周期覆盖范围认),
    剖面仍是整个窗口的合成,窗口范围写进 window。"""
    frame = P.tencent_kline(code, period=period, count=MULTI_KLINE_COUNT)
    if frame is None or frame.empty:
        raise DataNotAvailable(f"{code} 没有 {period} K 线")
    recs: list = sorted(frame.to_dict("records"), key=lambda r: str(r["date"]))
    dates = [str(r["date"]) for r in recs]
    if day:
        want = S.review_day(day)   # 未来 → ValueError;非交易日 → DataNotAvailable
        chosen = _pick_period(dates, period, want)
        if chosen is None:
            raise DataNotAvailable(
                f"{want} 不在腾讯 {period} K 线窗口里:{period} K 线只给最近 {len(recs)} 根,覆盖 {dates[0]}..{dates[-1]}")
    else:
        chosen = dates[-1]
    symbol = str(frame["code"].iloc[0])
    bars = [{"time": str(r["date"]), "high": float(r["high"]), "low": float(r["low"])} for r in recs]
    unit = _cn_price_unit(symbol)
    return {"code": symbol, "symbol_input": str(code), "day": chosen, "period": period, "unit": unit,
            "settled": _multi_settled(dates[-1], period), "bars": len(bars),
            "window": {"first": dates[0], "last": dates[-1], "bars": len(recs)},
            "profile": TPO.tpo_profile(bars, unit, period=period),
            "source_url": str(frame["source_url"].iloc[0]), "calc_version": CALC_VERSION}
"""四度空间(TPO / Market Profile)计算型端点 tpo_profile:腾讯分钟 K 线 → calc.tpo.tpo_profile。

- 分钟档 period ∈ m1 / m5 / m15 / m30 / m60(预注册在 PERIODS;腾讯分钟线只有不复权、最多最近 320 根,
  m5 一天 48 根 ≈ 6.7 个交易日 —— 窗口外的日子如实报缺口,不造数)。
- day 不给 = 分钟数据里最新的交易日(盘中也认,settled 由当日最后一根的时间定:≥ 15:00 才算收完);
  day 给了就校验:未来 → ValueError,非交易日 / 不在分钟窗口 → DataNotAvailable(原因写清,不写 0)。
- 单位按标的:指数报「点」、个股 / ETF 报「元」(mappers_astock._cn_price_unit,与日线证据同口径)。
- 分布本身全部交给 calc.tpo(桶宽 / POC / 价值区域 / IB / HVN / LVN / 缺口都是 calc 的确定性口径,
  改口径 = 改 calc 版本);本模块只取数、选日、拼 bars。
🔴 不支持北交所(腾讯分钟线为空,tencent_kline 自己抛)。"""
from __future__ import annotations

import os
import sys
from typing import Any, Optional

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

PERIODS = ("m1", "m5", "m15", "m30", "m60")   # 腾讯分钟档;改这里 = 新版本号,旧快照不回写
KLINE_COUNT = 320                              # 腾讯分钟线上限(与 tencent_kline 默认一致)
_CLOSE_HM = "15:00"                            # 当日最后一根 ≥ 这个时间才算收完(A 股 15:00 收盘)


def build_tpo_profile(code: str, day: Optional[str] = None, period: str = "m5") -> dict:
    """某标的某交易日的四度空间画像。返回 {code, day, period, unit, settled, bars, window, profile, source_url, calc_version}。

    profile 是 calc.tpo.tpo_profile 的完整信封(status / value / unit / reason / details);
    status ≠ ok 由映射层如实转缺口,这里不吞。"""
    period = str(period or "").lower()
    if period not in PERIODS:
        raise ValueError(f"period 只能是 {' / '.join(PERIODS)}(腾讯分钟档),收到 {period!r}")
    frame = P.tencent_kline(code, period=period, count=KLINE_COUNT)
    if frame is None or frame.empty:
        raise DataNotAvailable(f"{code} 没有 {period} 分钟 K 线")
    recs: list[dict[str, Any]] = frame.to_dict("records")
    by_day: dict[str, list[dict[str, Any]]] = {}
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
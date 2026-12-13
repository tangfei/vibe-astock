"""四度空间计算型端点(tpo_profile):腾讯 K 线替身 + calc.tpo 真算,全程不联网。

分钟档分布数字与 calc/tests/test_tpo.py 的 fixture A 同一组手算:6 根 m5(09:35..10:00),
日低 9.80 / 日高 10.60 → 自动桶宽 0.05、17 行、44 个字母;POC 行 8(中点 10.225,字母 B..F);
价值区域行 [4..11](VAL 10.00 / VAH 10.40,32 个字母,覆盖率 32/44);HVN 行 5..10、LVN 行 0,1,2,14,15,16、无缺口。
sh000001 → 单位「点」(_cn_price_unit);sz300308 → 「元」。
日 / 周 / 月档:跨期合成剖面(每根一列)、settled 按末根周期走完判;方向读数 = 日 K 替身(40 根严格上行)
→ conditional_up_rate 真算:three_up 满足且 36 个样本全上涨、above_ma20 19 个样本不足 30 报空。"""
from __future__ import annotations

import json
import os
import sys
from datetime import date, timedelta
from typing import Optional

import pandas as pd
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
REPO = os.path.normpath(os.path.join(SCRIPTS, "..", "..", "..", ".."))
sys.path.insert(0, SCRIPTS)
from test_registry_sources import _ctx  # noqa: E402
from sources import astock_ported as P  # noqa: E402
from sources import mappers_tpo as M  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources import tpo as T  # noqa: E402
from sources._http import DataNotAvailable  # noqa: E402

REGISTRY = os.path.join(REPO, "datasources", "registry.json")
URL = "https://web.ifzq.gtimg.cn/appstock/app/kline/mkline"
URL_DAY = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"

# fixture A 的 6 根(时间, 低, 高)—— 与 calc/tests/test_tpo.py 同一组手算
DAY_BARS = [("09:35", 9.80, 10.10), ("09:40", 9.95, 10.30), ("09:45", 10.00, 10.20),
            ("09:50", 10.05, 10.45), ("09:55", 10.20, 10.60), ("10:00", 10.10, 10.35)]

# 日 / 周 / 月档替身:5 个交易日(2026-11-30 周一 .. 2026-12-04 周五)
MULTI_DATES = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
# 方向读数替身:40 根严格上行的日 K(open=c、high=c+1、low=c-1、close=c)
DIR_START = date(2026, 10, 1)


def _frame(code: str = "sh000001", days: Optional[dict] = None) -> pd.DataFrame:
    """腾讯分钟线的替身帧:days = {日期: [(HM, 低, 高), …]},默认两天各 6 根(fixture A)。"""
    days = {"2026-12-10": DAY_BARS, "2026-12-11": DAY_BARS} if days is None else days
    rows = []
    for day, bars in days.items():
        for hm, lo, hi in bars:
            rows.append({"datetime": f"{day} {hm}", "open": lo, "high": hi, "low": lo, "close": hi,
                         "volume": 1000.0, "turnover_rate_pct": None, "code": code, "source_url": URL})
    return pd.DataFrame(rows)


def _multi_frame(code: str = "sh000001", dates: Optional[list] = None) -> pd.DataFrame:
    """腾讯日 / 周 / 月 K 线的替身帧:每行一根,价格随序号抬升(跨期剖面成形)。"""
    dates = MULTI_DATES if dates is None else dates
    rows = []
    for i, d in enumerate(dates):
        lo = 10.0 + i * 0.1
        rows.append({"date": d, "open": lo, "high": lo + 0.5, "low": lo, "close": lo + 0.3,
                     "volume": 1000.0, "adjust": "qfq", "code": code, "source_url": URL_DAY})
    return pd.DataFrame(rows)


def _direction_frame(code: str = "sh000001", n: int = 40) -> pd.DataFrame:
    """方向读数的日 K 替身:n 根严格上行(收盘逐根 +1)→ three_up / upper_third 等条件可手算。"""
    rows = []
    for i in range(n):
        c = float(5 + i)
        rows.append({"date": (DIR_START + timedelta(days=i)).isoformat(), "open": c, "high": c + 1.0,
                     "low": max(c - 1.0, 0.01), "close": c, "volume": 1000.0, "code": code, "source_url": URL_DAY})
    return pd.DataFrame(rows)


def _frames(minute: Optional[pd.DataFrame] = None, multi: Optional[pd.DataFrame] = None,
            direction: Optional[pd.DataFrame] = None) -> dict:
    return {"minute": minute if minute is not None else _frame(),
            "multi": multi if multi is not None else _multi_frame(),
            "direction": direction if direction is not None else _direction_frame()}


def _today(monkeypatch, today: str = "2026-12-12", trade_days: tuple = ("2026-12-01", "2026-12-09", "2026-12-10", "2026-12-11")) -> None:
    """today_sh 固定;review_day 按真口径替身(未来 → ValueError;不在交易日名单 → DataNotAvailable)。"""
    monkeypatch.setattr(S, "today_sh", lambda: today)

    def rev(d: Optional[str]) -> str:
        if not d:
            return trade_days[-1]
        if d > today:
            raise ValueError(f"{d} 还没到")
        if d not in trade_days:
            raise DataNotAvailable(f"{d} 不是交易日")
        return d
    monkeypatch.setattr(S, "review_day", rev)


def _kline(monkeypatch, frames: Optional[dict] = None, seen: Optional[list] = None,
           fail_direction: bool = False) -> None:
    """tencent_kline 替身:按档位与 count 分发 —— 分钟档 / 日周月 TPO(count=640)/ 方向读数日 K(count=160)。"""
    fr = frames if frames is not None else _frames()

    def fake(code, period="day", adjust=None, start=None, end=None, count=320):
        if seen is not None:
            seen.append((code, period, count))
        if fail_direction and period == "day" and count == T.DIRECTION_KLINE_COUNT:
            raise RuntimeError("腾讯 K 线三个入口均不可用(可能被限流,稍后重试)")
        if period in T.MINUTE_PERIODS:
            return fr["minute"]
        if count == T.DIRECTION_KLINE_COUNT:
            return fr["direction"]
        return fr["multi"]
    monkeypatch.setattr(P, "tencent_kline", fake)


def _mctx(symbol: str = "sh000001") -> dict:
    return _ctx(symbol=symbol, market="CN", source="tencent+calc", ep={"id": "tpo_profile"})


# ================================================================ 取数层:分钟档
class TestBuild:
    def test_day_none_uses_latest_day_with_bars(self, monkeypatch):
        seen: list = []
        _kline(monkeypatch, seen=seen)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        assert seen == [("sh000001", "m5", 320), ("sh000001", "day", T.DIRECTION_KLINE_COUNT)], "分钟线 + 方向读数的日 K"
        assert r["day"] == "2026-12-11" and r["code"] == "sh000001" and r["unit"] == "点"
        assert r["window"] == {"first": "2026-12-10", "last": "2026-12-11", "bars": 12}
        assert r["settled"] is True, "最新一天(2026-12-11)早于 today → 已收盘"
        prof = r["profile"]
        assert prof["status"] == "ok" and prof["unit"] == "点"
        d = prof["details"]
        assert d["bucket"] == pytest.approx(0.05) and d["total_letters"] == 44
        assert d["poc"]["idx"] == 8 and d["poc"]["mid"] == pytest.approx(10.225)
        assert d["value_area"]["val"] == pytest.approx(10.00) and d["value_area"]["vah"] == pytest.approx(10.40)
        assert d["ib"]["basis"] == "minutes", "分钟档 IB 口径 = 自首根 30 分钟"
        assert r["bars"] == 6 and r["period"] == "m5" and r["calc_version"]

    def test_settled_by_last_bar_time(self, monkeypatch):
        # 当天(= today)最后一根 14:35 → 没收盘;补到 15:00 → 收盘
        _today(monkeypatch, today="2026-12-11", trade_days=("2026-12-11",))
        intraday = {"2026-12-11": DAY_BARS[:4] + [("14:30", 10.20, 10.40), ("14:35", 10.30, 10.50)]}
        _kline(monkeypatch, _frames(minute=_frame(days=intraday)))
        r = T.build_tpo_profile("sh000001")
        assert r["settled"] is False and r["day"] == "2026-12-11"
        closed = {"2026-12-11": DAY_BARS[:5] + [("15:00", 10.10, 10.35)]}
        _kline(monkeypatch, _frames(minute=_frame(days=closed)))
        r2 = T.build_tpo_profile("sh000001")
        assert r2["settled"] is True

    def test_day_given_in_window(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001", day="2026-12-10")
        assert r["day"] == "2026-12-10" and r["settled"] is True, "过去的日子一律算收盘"
        assert r["profile"]["details"]["poc"]["idx"] == 8

    def test_day_outside_minute_window(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch)
        with pytest.raises(DataNotAvailable, match="不在腾讯分钟线窗口里"):
            T.build_tpo_profile("sh000001", day="2026-12-09")
        with pytest.raises(DataNotAvailable, match="覆盖 2026-12-10..2026-12-11"):
            T.build_tpo_profile("sh000001", day="2026-12-01")

    def test_day_future_and_non_trade_rejected(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch)
        with pytest.raises(ValueError, match="还没到"):
            T.build_tpo_profile("sh000001", day="2026-12-13")
        with pytest.raises(DataNotAvailable, match="不是交易日"):
            T.build_tpo_profile("sh000001", day="2026-12-05")

    def test_bad_period_and_empty_frame(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch)
        with pytest.raises(ValueError, match="period 只能是"):
            T.build_tpo_profile("sh000001", period="m2")
        with pytest.raises(ValueError, match="period 只能是"):
            T.build_tpo_profile("sh000001", period="quarter")
        _kline(monkeypatch, _frames(minute=pd.DataFrame()))
        with pytest.raises(DataNotAvailable, match="没有 m5 分钟 K 线"):
            T.build_tpo_profile("sh000001")

    def test_uppercase_period_normalized(self, monkeypatch):
        seen: list = []
        _kline(monkeypatch, seen=seen)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001", period="M15")
        assert r["period"] == "m15" and seen == [("sh000001", "m15", 320), ("sh000001", "day", T.DIRECTION_KLINE_COUNT)]

    def test_stock_unit_yuan(self, monkeypatch):
        _kline(monkeypatch, _frames(minute=_frame(code="sz300308")))
        _today(monkeypatch)
        r = T.build_tpo_profile("sz300308")
        assert r["unit"] == "元" and r["code"] == "sz300308"

    def test_single_bar_day_not_meaningful(self, monkeypatch):
        _kline(monkeypatch, _frames(minute=_frame(days={"2026-12-11": [DAY_BARS[0]]})))
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        assert r["profile"]["status"] == "not_meaningful" and "1 根" in r["profile"]["reason"]


# ================================================================ 取数层:日 / 周 / 月档
class TestMultiPeriod:
    def test_day_period_profile_settled_and_window(self, monkeypatch):
        seen: list = []
        _kline(monkeypatch, seen=seen)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001", period="day")
        assert ("sh000001", "day", T.MULTI_KLINE_COUNT) in seen, "日档 TPO 取最近 640 根"
        assert ("sh000001", "day", T.DIRECTION_KLINE_COUNT) in seen, "方向读数另取 160 根"
        assert r["period"] == "day" and r["day"] == "2026-12-04", "day 不给 = 窗口末根"
        assert r["bars"] == 5 and r["unit"] == "点"
        assert r["window"] == {"first": "2026-11-30", "last": "2026-12-04", "bars": 5}
        assert r["settled"] is True, "末根 2026-12-04 早于 today → 收完"
        prof = r["profile"]
        assert prof["status"] == "ok"
        d = prof["details"]
        assert d["params"]["period"] == "day"
        assert d["ib"]["basis"] == "first_bar", "日 / 周 / 月档 IB = 首根 K 线高低"
        assert d["ib"]["high"] == pytest.approx(10.5) and d["ib"]["low"] == pytest.approx(10.0), "首根 11-30 的高 / 低"
        assert d["columns"][0]["time"] == "2026-11-30" and d["columns"][-1]["time"] == "2026-12-04"
        assert d["day"]["low"] == pytest.approx(10.0) and d["day"]["high"] == pytest.approx(10.9)

    def test_day_period_unsettled_when_last_bar_is_today(self, monkeypatch):
        _kline(monkeypatch, _frames(multi=_multi_frame(dates=MULTI_DATES[:4] + ["2026-12-11"])))
        _today(monkeypatch, today="2026-12-11", trade_days=("2026-12-11",))
        r = T.build_tpo_profile("sh000001", period="day")
        assert r["settled"] is False, "末根就是今天 → 半天,未收完"
        assert r["day"] == "2026-12-11"

    def test_day_period_day_anchor_and_window_miss(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch, trade_days=("2026-11-27", "2026-12-02", "2026-12-04"))
        r = T.build_tpo_profile("sh000001", period="day", day="2026-12-02")
        assert r["day"] == "2026-12-02" and r["bars"] == 5, "day 在窗口里 → 锚定日;剖面仍是整窗合成"
        with pytest.raises(DataNotAvailable, match="不在腾讯 day K 线窗口里"):
            T.build_tpo_profile("sh000001", period="day", day="2026-11-27")
        with pytest.raises(DataNotAvailable, match="覆盖 2026-11-30..2026-12-04"):
            T.build_tpo_profile("sh000001", period="day", day="2026-11-27")

    def test_week_period_day_picks_by_period_span(self, monkeypatch):
        # 周档:2026-11-30(周一..12-06)与 2026-12-07(周一..12-13);锚定日按周期覆盖范围认
        weeks = _multi_frame(dates=["2026-11-30", "2026-12-07"])
        _kline(monkeypatch, _frames(multi=weeks))
        _today(monkeypatch, today="2026-12-12",
               trade_days=("2026-12-09", "2026-12-10", "2026-12-02", "2026-11-20", "2026-11-23"))
        r = T.build_tpo_profile("sh000001", period="week", day="2026-12-10")
        assert r["day"] == "2026-12-07", "payload day = 锚定日所在周期的首日"
        assert r["bars"] == 2 and r["settled"] is False, "末根是本周(12-07..12-13 没走完)→ 半根"
        assert T.build_tpo_profile("sh000001", period="week", day="2026-12-02")["day"] == "2026-11-30", "上周三 → 上周一那根"
        with pytest.raises(DataNotAvailable, match="不在腾讯 week K 线窗口里"):
            T.build_tpo_profile("sh000001", period="week", day="2026-11-20")
        with pytest.raises(DataNotAvailable, match="覆盖 2026-11-30..2026-12-07"):
            T.build_tpo_profile("sh000001", period="week", day="2026-11-23")

    def test_month_period_settled_by_month_end(self, monkeypatch):
        months = _multi_frame(dates=["2026-10-01", "2026-11-01", "2026-12-01"])
        _kline(monkeypatch, _frames(multi=months))
        _today(monkeypatch, today="2026-12-12", trade_days=("2026-12-01", "2026-12-11"))
        r = T.build_tpo_profile("sh000001", period="month", day="2026-12-11")
        assert r["day"] == "2026-12-01" and r["bars"] == 3
        assert r["settled"] is False, "本月没走完 → 半根"
        _today(monkeypatch, today="2027-01-05", trade_days=("2026-12-11",))
        r2 = T.build_tpo_profile("sh000001", period="month")
        assert r2["settled"] is True and r2["day"] == "2026-12-01"

    def test_week_month_uppercase_and_stock_unit(self, monkeypatch):
        _kline(monkeypatch, _frames(minute=_frame(code="sz300308"), multi=_multi_frame(code="sz300308")))
        _today(monkeypatch)
        r = T.build_tpo_profile("sz300308", period="WEEK")
        assert r["period"] == "week" and r["unit"] == "元"
        r2 = T.build_tpo_profile("sz300308", period="Month")
        assert r2["period"] == "month"


# ================================================================ 取数层:方向读数(条件命中率)
class TestDirection:
    def test_direction_present_with_samples(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        assert r["direction_error"] is None
        d = r["direction"]
        assert d is not None and d["status"] == "ok"
        conds = {c["key"]: c for c in d["conditions"]}
        assert set(conds) == {"above_ma20", "breakout_20", "three_up", "upper_third"}
        # 40 根严格上行:three_up t≥3 全满足,t=3..38 共 36 个样本、次日全上涨
        assert conds["three_up"]["state"] is True and conds["three_up"]["samples"] == 36
        assert conds["three_up"]["up_count"] == 36 and conds["three_up"]["up_rate"] == 1.0
        # above_ma20:t=20..38 共 19 个样本 < min_samples 30 → 报空,不拿小样本冒充概率
        assert conds["above_ma20"]["state"] is True and conds["above_ma20"]["samples"] == 19
        assert conds["above_ma20"]["up_rate"] is None and conds["above_ma20"]["up_count"] is None
        # breakout_20(收盘 = 前高 +1 之内)与 upper_third(收盘在区间正中)都不满足
        assert conds["breakout_20"]["state"] is False and conds["breakout_20"]["samples"] == 0
        assert conds["upper_third"]["state"] is False
        assert d["min_samples"] == 30 and d["lookback"] == 120 and d["bars"] == 40
        assert d["first_date"] == "2026-10-01" and d["last_date"] == (DIR_START + timedelta(days=39)).isoformat()

    def test_direction_fetch_failure_is_not_silent(self, monkeypatch):
        _kline(monkeypatch, fail_direction=True)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        assert r["direction"] is None
        assert r["direction_error"] and "日 K 线没取到" in r["direction_error"] and "RuntimeError" in r["direction_error"]
        assert r["profile"]["status"] == "ok", "方向读数是缺口,分布照出"

    def test_direction_too_few_bars_reports_empty(self, monkeypatch):
        _kline(monkeypatch, _frames(direction=_direction_frame(n=3)))
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        assert r["direction_error"] is None
        assert r["direction"]["status"] == "not_meaningful" and "3 根" in r["direction"]["reason"]
        assert not r["direction"].get("conditions")

    def test_direction_alongside_multi_period(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001", period="week")
        assert r["direction"] is not None and r["direction"]["status"] == "ok", "方向读数固定按日 K,与档位无关"


# ================================================================ 映射层
class TestMapper:
    def test_shape_notes_and_computation(self, monkeypatch):
        _kline(monkeypatch)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        d = M.tpo_profile_map(r, _mctx())
        assert d.get("status") is None, "收盘日 + 方向读数取到 → 不 partial"
        got = {e["field"]: e for e in d["evidence"]}
        assert set(got) == {"tpo_poc", "tpo_vah", "tpo_val", "tpo_va_letters", "tpo_va_coverage", "tpo_ib_high",
                            "tpo_ib_low", "tpo_day_high", "tpo_day_low", "tpo_bucket", "tpo_rows", "tpo_letters",
                            "tpo_bars", "tpo_hvn_rows", "tpo_lvn_rows", "tpo_gap_rows"}
        assert (got["tpo_poc"]["value"], got["tpo_poc"]["unit"], got["tpo_poc"]["period"]) == (pytest.approx(10.225), "点", "2026-12-11")
        assert got["tpo_vah"]["value"] == pytest.approx(10.40) and got["tpo_val"]["value"] == pytest.approx(10.00)
        assert (got["tpo_va_letters"]["value"], got["tpo_va_letters"]["unit"]) == (32, "个")
        assert got["tpo_va_coverage"]["value"] == pytest.approx(32 / 44) and got["tpo_va_coverage"]["unit"] == "小数"
        assert got["tpo_ib_high"]["value"] == pytest.approx(10.60) and got["tpo_ib_low"]["value"] == pytest.approx(9.80)
        assert (got["tpo_rows"]["value"], got["tpo_letters"]["value"], got["tpo_bars"]["value"]) == (17, 44, 6)
        assert got["tpo_bucket"]["value"] == pytest.approx(0.05)
        assert (got["tpo_hvn_rows"]["value"], got["tpo_lvn_rows"]["value"], got["tpo_gap_rows"]["value"]) == (6, 6, 0)
        assert all(e.get("note") for e in d["evidence"]), "每条 note 写清口径与来源"
        # 证据句:来源 + 分布口径 + 方向读数(条件命中率,带窗口 / 最少样本 / 各条件样本数)
        note = got["tpo_poc"]["note"]
        assert "m5 分钟 K 线(不复权,当日 6 根)" in note
        assert "IB 30 分钟" in note
        assert "条件命中率" in note and "最少样本 30" in note and "各条件样本数" in note and "§2e" in note
        assert "收盘在 20 日均线上方 19" in note and "连续三根收涨 36" in note
        comp = d["extra"]["computation"]
        assert comp["kind"] == "computed_endpoint" and comp["library"] == "calc.tpo.tpo_profile + calc.tpo.conditional_up_rate"
        assert comp["params"]["period"] == "m5" and comp["params"]["va_pct"] == 0.7 and comp["params"]["bucket"] == "auto"
        assert URL in comp["note"] and "2026-12-10..2026-12-11" in comp["note"] and "分钟只有不复权" in comp["note"]
        assert d["extra"]["day"] == "2026-12-11" and d["extra"]["unit"] == "点" and d["extra"]["result"] is r
        assert d["extra"]["settled"] is True
        assert d["extra"]["period"] == "m5" and d["extra"]["ib_basis"] == "minutes"
        assert d["extra"]["direction"] is r["direction"] and d["extra"]["direction_error"] is None

    def test_ib_note_carries_first_bar_basis(self, monkeypatch):
        _kline(monkeypatch, _frames(multi=_multi_frame()))
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001", period="day")
        d = M.tpo_profile_map(r, _mctx())
        got = {e["field"]: e for e in d["evidence"]}
        assert "IB = 首根 K 线的最高" in got["tpo_ib_high"]["note"] and "IB = 首根 K 线的最低" in got["tpo_ib_low"]["note"]
        assert "日 K 线(前复权,共 5 根,跨期合成剖面)" in got["tpo_poc"]["note"]
        assert "2026-11-30..2026-12-04" in got["tpo_poc"]["note"]
        assert d["extra"]["ib_basis"] == "first_bar" and d["extra"]["period"] == "day"
        assert "窗口内参与计算的 K 线根数" in got["tpo_bars"]["note"]
        assert "日 / 周 / 月默认前复权(qfq)" in d["extra"]["computation"]["note"]

    def test_direction_failure_marks_partial(self, monkeypatch):
        _kline(monkeypatch, fail_direction=True)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        d = M.tpo_profile_map(r, _mctx())
        assert d["status"] == "partial" and d["evidence"], "分布读数照出,方向缺口写进 degraded"
        assert "方向读数(条件命中率)没取到" in d["degraded"] and "日 K 线没取到" in d["degraded"]
        assert d["extra"]["direction"] is None and d["extra"]["direction_error"]

    def test_direction_not_meaningful_marks_partial(self, monkeypatch):
        _kline(monkeypatch, _frames(direction=_direction_frame(n=3)))
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        d = M.tpo_profile_map(r, _mctx())
        assert d["status"] == "partial"
        assert "方向读数(条件命中率)没算出来" in d["degraded"] and "3 根" in d["degraded"]

    def test_unsettled_day_is_partial(self, monkeypatch):
        _today(monkeypatch, today="2026-12-11", trade_days=("2026-12-11",))
        intraday = {"2026-12-11": DAY_BARS[:4] + [("14:30", 10.20, 10.40), ("14:35", 10.30, 10.50)]}
        _kline(monkeypatch, _frames(minute=_frame(days=intraday)))
        d = M.tpo_profile_map(T.build_tpo_profile("sh000001"), _mctx())
        assert d["status"] == "partial" and "还没收盘" in d["degraded"]
        assert d["evidence"], "没收盘也照出读数,只是不缓存"

    def test_profile_not_ok_is_failed(self, monkeypatch):
        _kline(monkeypatch, _frames(minute=_frame(days={"2026-12-11": [DAY_BARS[0]]})))
        _today(monkeypatch)
        d = M.tpo_profile_map(T.build_tpo_profile("sh000001"), _mctx())
        assert d["status"] == "failed" and not d["evidence"] and "四度空间没算出来" in d["reason"] and "1 根" in d["reason"]

    def test_empty_result_failed(self):
        d = M.tpo_profile_map({}, _mctx())
        assert d["status"] == "failed" and not d["evidence"] and "为空" in d["reason"]


# ================================================================ 注册表
def test_registry_entry():
    reg = json.load(open(REGISTRY, encoding="utf-8"))
    e = {x["id"]: x for x in reg["endpoints"]}["tpo_profile"]
    assert e["layer"] == "24 四度空间"
    assert (e["module"], e["function"], e["mapper_module"], e["mapper"]) == ("tpo", "build_tpo_profile", "mappers_tpo", "tpo_profile_map")
    assert e["computed"] is True and e["args"] == {"day": None, "period": "m5"}
    assert e["symbol_kind"] == "raw" and e["symbol_param"] == "code" and e["sample"] == "sh000001"
    assert e["source"] == "tencent+calc" and e["compliance"] == "cn-public" and e["enabled"] is True
    assert "320" in e["notes"] and "北交所" in e["notes"] and "不复权" in e["notes"]
    # 多周期与方向读数的声明
    assert "day/week/month" in e["notes"] and "640" in e["notes"] and "前复权" in e["notes"]
    assert "条件命中率" in e["notes"] and "conditional_up_rate" in e["notes"] and "direction_error" in e["notes"]
    assert callable(getattr(T, e["function"])) and callable(getattr(M, e["mapper"]))
    import inspect
    params = set(inspect.signature(T.build_tpo_profile).parameters)
    assert params == {"code", "day", "period"} and set(e["args"]) <= params
    assert set(T.PERIODS) == {"m1", "m5", "m15", "m30", "m60", "day", "week", "month"}
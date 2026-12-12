"""四度空间计算型端点(tpo_profile):腾讯分钟 K 线替身 + calc.tpo 真算,全程不联网。

分布数字与 calc/tests/test_tpo.py 的 fixture A 同一组手算:6 根 m5(09:35..10:00),
日低 9.80 / 日高 10.60 → 自动桶宽 0.05、17 行、44 个字母;POC 行 8(中点 10.225,字母 B..F);
价值区域行 [4..11](VAL 10.00 / VAH 10.40,32 个字母,覆盖率 32/44);HVN 行 5..10、LVN 行 0,1,2,14,15,16、无缺口。
sh000001 → 单位「点」(_cn_price_unit);sz300308 → 「元」。"""
from __future__ import annotations

import json
import os
import sys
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

# fixture A 的 6 根(时间, 低, 高)—— 与 calc/tests/test_tpo.py 同一组手算
DAY_BARS = [("09:35", 9.80, 10.10), ("09:40", 9.95, 10.30), ("09:45", 10.00, 10.20),
            ("09:50", 10.05, 10.45), ("09:55", 10.20, 10.60), ("10:00", 10.10, 10.35)]


def _frame(code: str = "sh000001", days: Optional[dict] = None) -> pd.DataFrame:
    """腾讯分钟线的替身帧:days = {日期: [(HM, 低, 高), …]},默认两天各 6 根(fixture A)。"""
    days = {"2026-12-10": DAY_BARS, "2026-12-11": DAY_BARS} if days is None else days
    rows = []
    for day, bars in days.items():
        for hm, lo, hi in bars:
            rows.append({"datetime": f"{day} {hm}", "open": lo, "high": hi, "low": lo, "close": hi,
                         "volume": 1000.0, "turnover_rate_pct": None, "code": code, "source_url": URL})
    return pd.DataFrame(rows)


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


def _kline(monkeypatch, frame: pd.DataFrame, seen: Optional[list] = None) -> None:
    def fake(code, period="day", adjust=None, start=None, end=None, count=320):
        if seen is not None:
            seen.append((code, period, count))
        return frame
    monkeypatch.setattr(P, "tencent_kline", fake)


def _mctx(symbol: str = "sh000001") -> dict:
    return _ctx(symbol=symbol, market="CN", source="tencent+calc", ep={"id": "tpo_profile"})


# ================================================================ 取数层
class TestBuild:
    def test_day_none_uses_latest_day_with_bars(self, monkeypatch):
        seen: list = []
        _kline(monkeypatch, _frame(), seen)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        assert seen == [("sh000001", "m5", 320)], "默认 m5、最近 320 根"
        assert r["day"] == "2026-12-11" and r["code"] == "sh000001" and r["unit"] == "点"
        assert r["window"] == {"first": "2026-12-10", "last": "2026-12-11", "bars": 12}
        assert r["settled"] is True, "最新一天(2026-12-11)早于 today → 已收盘"
        prof = r["profile"]
        assert prof["status"] == "ok" and prof["unit"] == "点"
        d = prof["details"]
        assert d["bucket"] == pytest.approx(0.05) and d["total_letters"] == 44
        assert d["poc"]["idx"] == 8 and d["poc"]["mid"] == pytest.approx(10.225)
        assert d["value_area"]["val"] == pytest.approx(10.00) and d["value_area"]["vah"] == pytest.approx(10.40)
        assert r["bars"] == 6 and r["period"] == "m5" and r["calc_version"]

    def test_settled_by_last_bar_time(self, monkeypatch):
        # 当天(= today)最后一根 14:35 → 没收盘;补到 15:00 → 收盘
        _today(monkeypatch, today="2026-12-11", trade_days=("2026-12-11",))
        intraday = {"2026-12-11": DAY_BARS[:4] + [("14:30", 10.20, 10.40), ("14:35", 10.30, 10.50)]}
        _kline(monkeypatch, _frame(days=intraday))
        r = T.build_tpo_profile("sh000001")
        assert r["settled"] is False and r["day"] == "2026-12-11"
        closed = {"2026-12-11": DAY_BARS[:5] + [("15:00", 10.10, 10.35)]}
        _kline(monkeypatch, _frame(days=closed))
        r2 = T.build_tpo_profile("sh000001")
        assert r2["settled"] is True

    def test_day_given_in_window(self, monkeypatch):
        _kline(monkeypatch, _frame())
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001", day="2026-12-10")
        assert r["day"] == "2026-12-10" and r["settled"] is True, "过去的日子一律算收盘"
        assert r["profile"]["details"]["poc"]["idx"] == 8

    def test_day_outside_minute_window(self, monkeypatch):
        _kline(monkeypatch, _frame())
        _today(monkeypatch)
        with pytest.raises(DataNotAvailable, match="不在腾讯分钟线窗口里"):
            T.build_tpo_profile("sh000001", day="2026-12-09")
        with pytest.raises(DataNotAvailable, match="覆盖 2026-12-10..2026-12-11"):
            T.build_tpo_profile("sh000001", day="2026-12-01")

    def test_day_future_and_non_trade_rejected(self, monkeypatch):
        _kline(monkeypatch, _frame())
        _today(monkeypatch)
        with pytest.raises(ValueError, match="还没到"):
            T.build_tpo_profile("sh000001", day="2026-12-13")
        with pytest.raises(DataNotAvailable, match="不是交易日"):
            T.build_tpo_profile("sh000001", day="2026-12-05")

    def test_bad_period_and_empty_frame(self, monkeypatch):
        _kline(monkeypatch, _frame())
        _today(monkeypatch)
        with pytest.raises(ValueError, match="period 只能是"):
            T.build_tpo_profile("sh000001", period="day")
        with pytest.raises(ValueError, match="period 只能是"):
            T.build_tpo_profile("sh000001", period="m2")
        _kline(monkeypatch, pd.DataFrame())
        with pytest.raises(DataNotAvailable, match="没有 m5 分钟 K 线"):
            T.build_tpo_profile("sh000001")

    def test_uppercase_period_normalized(self, monkeypatch):
        seen: list = []
        _kline(monkeypatch, _frame(), seen)
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001", period="M15")
        assert r["period"] == "m15" and seen == [("sh000001", "m15", 320)]

    def test_stock_unit_yuan(self, monkeypatch):
        _kline(monkeypatch, _frame(code="sz300308"))
        _today(monkeypatch)
        r = T.build_tpo_profile("sz300308")
        assert r["unit"] == "元" and r["code"] == "sz300308"

    def test_single_bar_day_not_meaningful(self, monkeypatch):
        _kline(monkeypatch, _frame(days={"2026-12-11": [DAY_BARS[0]]}))
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        assert r["profile"]["status"] == "not_meaningful" and "1 根" in r["profile"]["reason"]


# ================================================================ 映射层
class TestMapper:
    def test_shape_notes_and_computation(self, monkeypatch):
        _kline(monkeypatch, _frame())
        _today(monkeypatch)
        r = T.build_tpo_profile("sh000001")
        d = M.tpo_profile_map(r, _mctx())
        assert d.get("status") is None, "收盘日 → 不 partial"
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
        comp = d["extra"]["computation"]
        assert comp["kind"] == "computed_endpoint" and comp["library"] == "calc.tpo.tpo_profile"
        assert comp["params"]["period"] == "m5" and comp["params"]["va_pct"] == 0.7 and comp["params"]["bucket"] == "auto"
        assert URL in comp["note"] and "2026-12-10..2026-12-11" in comp["note"]
        assert d["extra"]["day"] == "2026-12-11" and d["extra"]["unit"] == "点" and d["extra"]["result"] is r
        assert d["extra"]["settled"] is True

    def test_unsettled_day_is_partial(self, monkeypatch):
        _today(monkeypatch, today="2026-12-11", trade_days=("2026-12-11",))
        intraday = {"2026-12-11": DAY_BARS[:4] + [("14:30", 10.20, 10.40), ("14:35", 10.30, 10.50)]}
        _kline(monkeypatch, _frame(days=intraday))
        d = M.tpo_profile_map(T.build_tpo_profile("sh000001"), _mctx())
        assert d["status"] == "partial" and "还没收盘" in d["degraded"]
        assert d["evidence"], "没收盘也照出读数,只是不缓存"

    def test_profile_not_ok_is_failed(self, monkeypatch):
        _kline(monkeypatch, _frame(days={"2026-12-11": [DAY_BARS[0]]}))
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
    assert callable(getattr(T, e["function"])) and callable(getattr(M, e["mapper"]))
    import inspect
    params = set(inspect.signature(T.build_tpo_profile).parameters)
    assert params == {"code", "day", "period"} and set(e["args"]) <= params
"""同花顺金融数据 API(扶摇):源模块信封 / 翻页 / 参数守卫、短线六件 builder、映射层、
涨停原因与交易日历的降级链、注册表登记。全程不联网:HTTP 层与扶摇包装全部换假。"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime

import pytest

from common import TZ_SH
from sources import hithink_fuyao as FY
from sources import mappers_fuyao as M
from sources import shortline as S
from sources import shortline_fuyao as F
from sources import shortline_themes as T
from test_registry_sources import _ctx

REGISTRY = os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", "datasources", "registry.json")
DAY = "2026-12-11"
_FUYAO_IDS = ("cn_fuyao_limit_up_pool", "cn_fuyao_limit_break_pool", "cn_fuyao_limit_down_pool",
              "cn_fuyao_ladder_matrix", "cn_fuyao_limit_up_statistics", "cn_fuyao_abnormal_monitor")


def _mctx(ep_id: str, **kw):
    return _ctx(symbol="MARKET", market="CN", source="hithink-fuyao", ep={"id": ep_id}, **kw)


# ---------------------------------------------------------------- 源模块:信封 / 翻页 / 参数
class _Resp:
    def __init__(self, payload: dict, status: int = 200, text: str = ""):
        self._payload, self.status_code, self.text = payload, status, text

    def json(self) -> dict:
        return self._payload


class TestModule:
    def test_missing_key_fails_loudly(self, monkeypatch):
        monkeypatch.delenv("HITHINK_FINANCE_API_KEY", raising=False)
        with pytest.raises(RuntimeError, match="HITHINK_FINANCE_API_KEY"):
            FY.trading_days()

    def test_business_error_carries_code_and_request_id(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "test-key")
        monkeypatch.setattr(FY, "http_get", lambda *a, **k: _Resp({"code": 1002, "message": "sort_field 不合法", "request_id": "rid-1"}))
        with pytest.raises(RuntimeError, match="1002") as ei:
            FY.limit_up_ladder()
        assert "sort_field" in str(ei.value) and "rid-1" in str(ei.value)

    def test_http_error_raises(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setattr(FY, "http_get", lambda *a, **k: _Resp({}, status=502, text="bad gateway"))
        with pytest.raises(RuntimeError, match="HTTP 502"):
            FY.trading_days()

    def test_day_ms_is_shanghai_midnight(self):
        ms = FY.day_ms("2026-12-11")
        assert datetime.fromtimestamp(ms / 1000, TZ_SH).strftime("%Y%m%d") == "20261211"
        assert FY.day_ms("20261211") == ms
        with pytest.raises(ValueError):
            FY.day_ms("2026-12-1")

    def test_paged_collects_until_total(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        pages = {1: ([{"ticker": "600000"}, {"ticker": "600001"}], 3), 2: ([{"ticker": "600002"}], 3)}
        calls: list = []

        def fake(path: str, params: dict | None = None, timeout: int = 20) -> dict:
            calls.append(params or {})
            items, total = pages[int(params["page"])]
            return {"timestamp": 0, "pagination": {"total": total}, "item": items}

        monkeypatch.setattr(FY, "_get", fake)
        rows = FY.limit_up_pool(date_ms=123)
        assert [r["ticker"] for r in rows] == ["600000", "600001", "600002"]
        assert calls[0]["date_ms"] == 123 and calls[0]["size"] == 200

    def test_paged_rejects_moving_total(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        pages = {1: ([{"ticker": "1"}], 3), 2: ([{"ticker": "2"}], 4)}

        def fake(path: str, params: dict | None = None, timeout: int = 20) -> dict:
            items, total = pages[int(params["page"])]
            return {"pagination": {"total": total}, "item": items}

        monkeypatch.setattr(FY, "_get", fake)
        with pytest.raises(ValueError, match="名单变了"):
            FY.limit_up_pool()

    def test_paged_empty_first_page_is_empty_not_error(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setattr(FY, "_get", lambda path, params=None, timeout=20: {"pagination": {"total": 0}, "item": []})
        assert FY.limit_down_pool(date_ms=1) == []

    def test_monitor_state_and_size_validated(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        with pytest.raises(ValueError, match="current"):
            FY.abnormal_monitor_list(state="all")
        with pytest.raises(ValueError, match="1..30"):
            FY.abnormal_monitor_list(size=99)

    def test_trading_days_drops_bad_items(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setattr(FY, "_get", lambda path, params=None, timeout=20:
                            {"item": [{"date_ms": 1, "date": "20261211"}, None, {"date": "20261214"}]})
        assert [d["date"] for d in FY.trading_days()] == ["20261211", "20261214"]


# ---------------------------------------------------------------- builder
_POOL = [
    {"thscode": "600001.SH", "ticker": "600001", "name": "甲", "is_st": False, "is_new": False, "last_price": 10.0,
     "price_change_ratio_pct": 10.02, "limit_up_time": "09:34", "limit_up_reason": "存储芯片", "continue_day_text": "2连板",
     "continue_day_cnt": 2, "seal_money": 123456789.0, "max_seal_money": 234567890.0},
    {"thscode": "000002.SZ", "ticker": "000002", "name": "乙", "last_price": 5.0, "price_change_ratio_pct": 9.98,
     "limit_up_time": "10:00", "limit_up_reason": None, "continue_day_text": "首板", "continue_day_cnt": 1,
     "seal_money": None, "max_seal_money": None},
]
_BREAK = [{"thscode": "600003.SH", "ticker": "600003", "name": "丙", "last_price": 8.0, "price_change_ratio_pct": 6.5,
           "open_times": 3, "turnover_ratio_pct": 8.1, "turnover": 1250000000.0}]
_DOWN = [{"thscode": "600004.SH", "ticker": "600004", "name": "丁", "last_price": 4.0, "price_change_ratio_pct": -10.0,
          "first_limit_time": "09:35", "last_limit_time": "14:56", "turnover_ratio_pct": 4.2}]
_LADDER = {"timestamp": 0, "window": {"length": 2, "date_list": ["20261211", "20261210"], "board_caps": {"two_board": 4}},
           "item": [{"date": "20261210", "boards": {"two_board": [{"thscode": "600001.SH", "ticker": "600001", "name": "甲",
                                                                   "board_num": 2, "seal_nextday": True, "sign_level": 1}],
                                                     "three_board": [], "four_board": [], "five_board": [], "six_board": [], "seven_over": []}},
                    {"date": "20261211", "boards": {"two_board": [], "three_board": [], "four_board": [], "five_board": [],
                                                     "six_board": [], "seven_over": []}}]}
_STATS = {"timestamp": 0, "trade_date": "2026-12-11", "seal_rate": 0.79, "open_stock_count": 15, "limit_up_stock_count": 57,
          "touched_limit_up_stock_count": 72,
          "page_boards": [{"board_level": "one", "stock_count": 30, "promotion_rate": None},
                          {"board_level": "two", "stock_count": 18, "promotion_rate": 0.33},
                          {"board_level": "five_plus", "stock_count": 2, "promotion_rate": 0.5}],
          "exact_boards": [{"board_num": 2, "stock_count": 18}, {"board_num": 5, "stock_count": 2}]}
_MONITOR = {"item": [{"thscode": "600825.SH", "name": "新华传媒", "start_date_ms": 1791734400000, "end_date_ms": None,
                      "monitor_type": 2, "monitor_label": "严重异动"},
                     {"thscode": None, "name": None, "start_date_ms": 1791734400000, "end_date_ms": None,
                      "monitor_type": 1, "monitor_label": "重点监控"}],
            "pagination": {"page": 1, "size": 30, "total": 2, "has_next": False}}


@pytest.fixture
def fy(monkeypatch):
    monkeypatch.setattr(FY, "limit_up_pool", lambda date_ms=None, **kw: [dict(x) for x in _POOL])
    monkeypatch.setattr(FY, "limit_break_pool", lambda date_ms=None: [dict(x) for x in _BREAK])
    monkeypatch.setattr(FY, "limit_down_pool", lambda date_ms=None: [dict(x) for x in _DOWN])
    monkeypatch.setattr(FY, "limit_up_ladder", lambda: _LADDER)
    monkeypatch.setattr(FY, "limit_up_statistics", lambda date=None: dict(_STATS))
    monkeypatch.setattr(FY, "abnormal_monitor_list", lambda state="current", page=1, size=30: _MONITOR)


@pytest.fixture
def day(monkeypatch):
    monkeypatch.setattr(S, "review_day", lambda d: d or DAY)
    monkeypatch.setattr(S, "is_settled", lambda d: True)
    monkeypatch.setattr(S, "prev_trade_date", lambda d: "2026-12-10")
    monkeypatch.setattr(S, "today_sh", lambda: DAY)


class TestBuilders:
    def test_limit_up_pool_normalizes_rows(self, fy, day):
        r = F.build_limit_up_pool()
        assert r["date"] == DAY and r["settled"] is True and r["available"] is True
        a, b = r["rows"]
        assert a["code"] == "600001" and a["thscode"] == "600001.SH" and a["boards"] == 2 and a["seal_time"] == "09:34"
        assert a["reason"] == "存储芯片" and a["boards_text"] == "2连板" and a["is_st"] is False
        assert b["reason"] is None and b["seal_money"] is None   # 未披露 → 保持 None,不补零
        assert "同花顺金融数据 API" in r["source_note"]

    def test_pool_passes_date_through_review_day(self, fy, monkeypatch):
        seen: list = []
        monkeypatch.setattr(S, "review_day", lambda d: seen.append(d) or DAY)
        monkeypatch.setattr(S, "is_settled", lambda d: True)
        F.build_limit_up_pool("20261210")
        assert seen == ["20261210"]

    def test_break_and_down_pools(self, fy, day):
        rb = F.build_limit_break_pool()
        assert rb["rows"][0] == {"code": "600003", "thscode": "600003.SH", "name": "丙", "price": 8.0, "ret": 6.5,
                                 "open_times": 3, "turnover_rate": 8.1, "turnover": 1250000000.0}
        rd = F.build_limit_down_pool()
        assert rd["rows"][0]["first_limit_time"] == "09:35" and rd["rows"][0]["last_limit_time"] == "14:56"

    def test_ladder_board_keys_and_order(self, fy, day):
        r = F.build_ladder_matrix()
        assert r["available"] is True and r["date"] == "2026-12-11" and r["settled"] is True
        assert [d["date"] for d in r["days"]] == ["2026-12-10", "2026-12-11"]   # 升序,源给的是倒序
        d0 = r["days"][0]["boards"]
        assert sorted(d0) == [2, 3, 4, 5, 6, 7] and d0[2][0]["code"] == "600001" and d0[2][0]["sealed_next"] is True
        assert d0[3] == []

    def test_ladder_empty_window_unavailable(self, fy, day, monkeypatch):
        monkeypatch.setattr(FY, "limit_up_ladder", lambda: {"window": {}, "item": []})
        r = F.build_ladder_matrix()
        assert r["available"] is False and r["reason"] and r["date"] is None

    def test_ladder_online_iso_dates(self, fy, day, monkeypatch):
        # spark 实测:天梯线上回 YYYY-MM-DD(vendored 文档写 yyyyMMdd)——两种都收,归一成 ISO;坏日期跳过
        online = {"timestamp": 0, "window": {"length": 1, "date_list": ["2026-12-11"], "board_caps": {}},
                  "item": [{"date": "2026-12-11", "boards": {"two_board": [{"thscode": "600002.SH", "ticker": "600002", "name": "乙",
                                                                            "board_num": 2, "seal_nextday": None, "sign_level": None}],
                                                             "three_board": [], "four_board": [], "five_board": [], "six_board": [], "seven_over": []}},
                           {"date": "乱码", "boards": {}}]}
        monkeypatch.setattr(FY, "limit_up_ladder", lambda: online)
        r = F.build_ladder_matrix()
        assert r["available"] is True and r["date"] == "2026-12-11"
        assert [d["date"] for d in r["days"]] == ["2026-12-11"]   # 坏日期被跳过
        assert r["days"][0]["boards"][2][0]["code"] == "600002"

    def test_statistics_trade_date_mismatch_is_unavailable(self, fy, day, monkeypatch):
        monkeypatch.setattr(FY, "limit_up_statistics", lambda date=None: {**_STATS, "trade_date": "2026-12-10"})
        r = F.build_limit_up_statistics()
        assert r["available"] is False and "2026-12-10" in r["reason"] and DAY in r["reason"]

    def test_statistics_keeps_null_seal_rate(self, fy, day, monkeypatch):
        monkeypatch.setattr(FY, "limit_up_statistics", lambda date=None: {**_STATS, "seal_rate": None})
        r = F.build_limit_up_statistics()
        assert r["available"] is True and r["seal_rate"] is None   # 未披露,不补零
        assert r["page_boards"]["one"]["promotion_rate"] is None and r["exact_boards"][5] == 2

    def test_monitor_null_identity_kept(self, fy, day):
        r = F.build_abnormal_monitor()
        assert r["rows"][0]["code"] == "600825" and re.match(r"^\d{4}-\d{2}-\d{2}$", r["rows"][0]["start"])
        assert r["rows"][0]["end"] is None
        assert r["rows"][1]["code"] is None and r["rows"][1]["name"] is None   # 未披露 → None,不编代码
        assert r["settled"] is True and r["state"] == "current" and r["has_next"] is False

    def test_monitor_history_settled_even_intraday(self, fy, day, monkeypatch):
        monkeypatch.setattr(S, "is_settled", lambda d: False)
        assert F.build_abnormal_monitor(state="history")["settled"] is True
        assert F.build_abnormal_monitor()["settled"] is False


# ---------------------------------------------------------------- 映射层
class TestMappers:
    def test_pool_map_aggregates_and_rows(self, fy, day):
        r = M.fuyao_limit_up_pool_map(F.build_limit_up_pool(), _mctx("cn_fuyao_limit_up_pool"))
        assert r.get("status") is None and not r["missing"]
        f = {(e["field"], e.get("record_key")): e for e in r["evidence"]}
        assert f[("limit_up_count", None)]["value"] == 2 and f[("limit_up_count", None)]["unit"] == "只"
        assert f[("limit_up_consec_count", None)]["value"] == 1
        assert f[("limit_up_reason_coverage", None)]["value"] == 1
        assert f[("limit_up_seal_money_total", None)]["value"] == 123456789.0   # 乙未披露,不计入合计
        assert f[("limit_up_ret", "600001")]["unit"] == "%" and f[("limit_up_boards", "600001")]["value"] == 2
        assert ("limit_up_reason", "000002") not in f   # 原因 null → 不记
        assert r["extra"]["text"].startswith(DAY) and "同花顺" in r["extra"]["text"]
        assert r["extra"]["computation"]["library"] == "sources.shortline_fuyao"

    def test_unsetled_pool_is_partial_not_cached(self, fy, day, monkeypatch):
        monkeypatch.setattr(S, "is_settled", lambda d: False)
        r = M.fuyao_limit_up_pool_map(F.build_limit_up_pool(), _mctx("cn_fuyao_limit_up_pool"))
        assert r["status"] == "partial" and "还没收盘" in r["degraded"]

    def test_empty_pool_records_zero_when_settled(self, fy, day, monkeypatch):
        monkeypatch.setattr(FY, "limit_up_pool", lambda date_ms=None, **kw: [])
        r = M.fuyao_limit_up_pool_map(F.build_limit_up_pool(), _mctx("cn_fuyao_limit_up_pool"))
        f = {e["field"]: e for e in r["evidence"]}
        assert f["limit_up_count"]["value"] == 0 and r.get("status") is None   # 已收盘的真实空池,不是 failed
        assert "limit_up_seal_money_total" not in f

    def test_ladder_map_counts_per_day(self, fy, day):
        r = M.fuyao_ladder_map(F.build_ladder_matrix(), _mctx("cn_fuyao_ladder_matrix"))
        assert r.get("status") is None
        f = {(e["field"], e.get("period"), e.get("record_key")): e["value"] for e in r["evidence"]}
        assert f[("ladder_board_count", "2026-12-10", None)] == 1
        assert f[("ladder_max_board", "2026-12-10", None)] == 2
        assert f[("ladder_level_count", "2026-12-10", "2板")] == 1
        assert f[("ladder_board_count", "2026-12-11", None)] == 0 and f[("ladder_max_board", "2026-12-11", None)] == 0

    def test_statistics_map_units_and_keys(self, fy, day):
        r = M.fuyao_statistics_map(F.build_limit_up_statistics(), _mctx("cn_fuyao_limit_up_statistics"))
        assert r.get("status") is None
        f = {(e["field"], e.get("record_key")): e for e in r["evidence"]}
        assert f[("seal_rate", None)]["value"] == 0.79 and f[("seal_rate", None)]["unit"] == "小数"
        assert f[("promotion_rate", "two")]["value"] == 0.33
        assert ("promotion_rate", "one") not in f   # one 档晋级率 null → 不记
        assert f[("exact_board_count", "5板")]["value"] == 2
        assert f[("limit_up_count", None)]["value"] == 57

    def test_statistics_mismatch_goes_missing(self, fy, day, monkeypatch):
        monkeypatch.setattr(FY, "limit_up_statistics", lambda date=None: {**_STATS, "trade_date": "2026-12-10"})
        r = M.fuyao_statistics_map(F.build_limit_up_statistics(), _mctx("cn_fuyao_limit_up_statistics"))
        assert r["status"] == "failed" and r["missing"][0]["field"] == "statistics" and "2026-12-10" in r["reason"]

    def test_monitor_map_null_rows_use_seq_keys(self, fy, day):
        r = M.fuyao_abnormal_monitor_map(F.build_abnormal_monitor(), _mctx("cn_fuyao_abnormal_monitor"))
        assert r.get("status") is None
        f = {(e["field"], e.get("record_key")): e["value"] for e in r["evidence"]}
        assert f[("abnormal_monitor_count", None)] == 2
        assert f[("abnormal_monitor_name", "600825")] == "新华传媒"
        assert ("abnormal_monitor_name", "#2") not in f   # 名称 null → 不记
        assert f[("abnormal_monitor_type", "#2")] == 1 and f[("abnormal_monitor_label", "#2")] == "重点监控"


# ---------------------------------------------------------------- 降级链:涨停原因
@pytest.fixture(autouse=True)
def _fresh_reasons():
    T._REASONS.clear()
    yield
    T._REASONS.clear()


class TestLimitReasonsChain:
    def test_fuyao_reasons_parses_pool(self, monkeypatch):
        monkeypatch.setattr(FY, "limit_up_pool", lambda date_ms=None, **kw: [
            {"ticker": "600001", "limit_up_reason": "存储芯片，股东增持"},
            {"ticker": "600002", "limit_up_reason": None},
            {"ticker": "600003", "limit_up_reason": "-"},
            {"ticker": "bad-code", "limit_up_reason": "题材"},
        ])
        reasons, note = T._fuyao_reasons("20261211")
        assert reasons == {"600001": "存储芯片+股东增持"}   # null / 占位符 / 坏代码都不进
        assert "1/4" in note and "同花顺金融数据 API" in note

    def test_fuyao_empty_pool_fails_not_caches(self, monkeypatch):
        monkeypatch.setattr(FY, "limit_up_pool", lambda date_ms=None, **kw: [])
        with pytest.raises(ValueError, match="没有可用的涨停原因"):
            T._fuyao_reasons("20261211")

    def test_fuyao_first_when_key_set(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")

        def boom(*a, **k):
            raise AssertionError("扶摇成功还去问问财 / 同花顺")

        monkeypatch.setattr(T, "_fuyao_reasons", lambda d8: ({"600001": "存储芯片"}, "来源：扶摇"))
        monkeypatch.setattr(T, "_iwencai_reasons", boom)
        monkeypatch.setattr(T, "_ths_reasons", boom)
        assert T.limit_reasons("2026-12-11") == ({"600001": "存储芯片"}, "来源：扶摇")

    def test_iwencai_success_after_fuyao_failure_notes_it(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setenv("IWENCAI_API_KEY", "k2")

        def bad_fy(d8: str):
            raise RuntimeError("HTTP 502")

        monkeypatch.setattr(T, "_fuyao_reasons", bad_fy)
        monkeypatch.setattr(T, "_iwencai_reasons", lambda d8: ({"002491": "酒店"}, "来源：问财"))
        reasons, note = T.limit_reasons("2026-12-11")
        assert reasons == {"002491": "酒店"} and "扶摇" in note and "改用问财" in note

    def test_full_chain_failure_says_all_and_is_not_cached(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setenv("IWENCAI_API_KEY", "k2")

        def bad_fy(d8: str):
            raise RuntimeError("HTTP 502")

        def bad_iwc(d8: str):
            raise RuntimeError("问财 500")

        def bad_ths(d8: str):
            raise ValueError("分页缺失")

        monkeypatch.setattr(T, "_fuyao_reasons", bad_fy)
        monkeypatch.setattr(T, "_iwencai_reasons", bad_iwc)
        monkeypatch.setattr(T, "_ths_reasons", bad_ths)
        reasons, note = T.limit_reasons("2026-12-11")
        assert reasons == {} and all(s in note for s in ("扶摇", "问财", "同花顺涨停揭秘"))
        monkeypatch.setattr(T, "_ths_reasons", lambda d8: ({"600000": "银行"}, "来源：同花顺"))
        assert T.limit_reasons("2026-12-11")[0] == {"600000": "银行"}, "失败不能被记住"


# ---------------------------------------------------------------- 降级链:交易日历
_CAL = ["20261009", "20261130", "20261210", "20261211"]


class TestCalendarFuyao:
    @pytest.fixture(autouse=True)
    def _fresh(self):
        S._MONTHS.clear()
        S._FUYAO_CAL = None
        S._FUYAO_CAL_DOWN = False
        yield
        S._MONTHS.clear()
        S._FUYAO_CAL = None
        S._FUYAO_CAL_DOWN = False

    def test_fuyao_month_when_key_set(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setattr(FY, "trading_days", lambda: [{"date_ms": 0, "date": d} for d in _CAL])
        monkeypatch.setattr(S, "today_sh", lambda: "2026-12-11")
        # API 回 yyyyMMdd,进 _MONTHS 前归一成 ISO 带横杠(与深交所回落同格式)
        assert S._fuyao_month(2026, 12) == ["2026-12-10", "2026-12-11"]
        assert S._fuyao_month(2026, 11) == ["2026-11-30"]
        assert S._fuyao_month(2026, 10) == ["2026-10-09"]
        assert S._fuyao_month(2026, 1) is None   # 窗口外的月份 → 回落深交所
        assert S._open_days_month(2026, 12) == ["2026-12-10", "2026-12-11"]

    def test_prev_trade_date_and_is_trade_day_flow(self, monkeypatch):
        # spark 实测回归:扶摇日历若不归一格式,open_days_between 的带横杠边界会把整月滤光
        # ("-" 排在数字前),prev_trade_date → None → review_day 报「找不到最近的已收盘交易日」
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setattr(FY, "trading_days", lambda: [{"date_ms": 0, "date": d} for d in _CAL])
        monkeypatch.setattr(S, "today_sh", lambda: "2026-12-14")
        assert S.open_days_between("2026-11-24", "2026-12-14") == ["2026-11-30", "2026-12-10", "2026-12-11"]
        assert S.prev_trade_date("2026-12-14") == "2026-12-11"
        assert S.is_trade_day("2026-12-11") is True
        assert S.is_trade_day("2026-12-13") is False   # 周末不在名单里

    def test_no_key_uses_szse(self, monkeypatch):
        monkeypatch.delenv("HITHINK_FINANCE_API_KEY", raising=False)
        calls: list = []

        def fake_cal(y: int, m: int) -> dict:
            calls.append((y, m))
            return {"date": [f"{y}-{m:02d}-09"], "is_open": [True]}   # 深交所 _official_date → isoformat,带横杠

        monkeypatch.setattr(S.P, "trading_calendar", fake_cal)
        assert S._open_days_month(2026, 12) == ["2026-12-09"] and calls == [(2026, 12)]

    def test_fuyao_failure_falls_back_and_is_negative_cached(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")

        def boom():
            raise RuntimeError("HTTP 502")

        monkeypatch.setattr(FY, "trading_days", boom)
        monkeypatch.setattr(S.P, "trading_calendar", lambda y, m: {"date": [f"{y}-{m:02d}-09"], "is_open": [True]})
        assert S._open_days_month(2026, 12) == ["2026-12-09"]
        assert S._FUYAO_CAL_DOWN is True
        assert S._fuyao_month(2026, 11) is None   # 负缓存:本进程不再拖慢每次月份查询

    def test_empty_window_falls_back(self, monkeypatch):
        monkeypatch.setenv("HITHINK_FINANCE_API_KEY", "k")
        monkeypatch.setattr(FY, "trading_days", lambda: [])
        monkeypatch.setattr(S, "today_sh", lambda: "2026-12-11")
        monkeypatch.setattr(S.P, "trading_calendar", lambda y, m: {"date": [f"{y}-{m:02d}-09"], "is_open": [True]})
        assert S._open_days_month(2026, 12) == ["2026-12-09"]


# ---------------------------------------------------------------- 注册表登记
class TestRegistryEntries:
    def test_fuyao_entries_registered(self):
        with open(REGISTRY, encoding="utf-8") as f:
            eps = {e["id"]: e for e in json.load(f)["endpoints"]}
        for ep_id in _FUYAO_IDS:
            e = eps[ep_id]
            assert e["auth_env"] == "HITHINK_FINANCE_API_KEY", ep_id
            assert e["module"] == "shortline_fuyao" and e["mapper_module"] == "mappers_fuyao", ep_id
            assert e["enabled"] is True and e.get("computed") is True, ep_id
            assert e["source"] == "hithink-fuyao" and e["symbol_kind"] == "none", ep_id
        assert eps["cn_fuyao_limit_up_pool"]["layer"] == "8 打板"
        assert eps["cn_fuyao_limit_break_pool"]["layer"] == "8 打板"
        assert eps["cn_fuyao_limit_down_pool"]["layer"] == "8 打板"
        assert eps["cn_fuyao_ladder_matrix"]["layer"] == "8 打板"
        assert eps["cn_fuyao_limit_up_statistics"]["layer"] == "10 情绪"
        assert eps["cn_fuyao_abnormal_monitor"]["layer"] == "21 事件驱动"
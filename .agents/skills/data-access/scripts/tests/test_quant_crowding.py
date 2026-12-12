"""全市场成交额集中度与拥挤读数(quant_market_crowding)。全程不联网:盘后包与国证2000成分都用替身。

小样本手算对照 —— 8 只 A 股,成交额 50 / 40 / 30 / 20 / 10 / 5 / 2.5 / 2.5 亿,合计 S = 160 亿,N = 8:
- top_share:8 × 1% / 5% / 10% 向上取整都只剩前 1 只 → p1 = p5 = p10 = 50 ÷ 160 = 31.25%;
- hhi = Σ(份额)² = (25+16+9+4+1+0.25+0.0625+0.0625) ÷ 256 = 0.21630859375 → 0.216309;effective_n = 1 ÷ hhi = 4.6;
- gini(升序):Σ i·x_i = 1022.5 亿,G = 2×1022.5 ÷ (8×160) − 9 ÷ 8 = 1.59765625 − 1.125 = 0.47265625 → 0.4727;
- breadth:涨 2 / 跌 2 / 平 1 / 无涨跌幅 3(收盘价没值、前收 ≤ 0、前收没值各一)→ up_share = 2 ÷ 5 = 40%,
  amount_up_share = (50+20) ÷ 160 = 43.75%;
- leadership:龙头 = 前 1 只(600001,+10%),其余已知 4 只中位数 = (−5% + 0%) ÷ 2 = −2.5% → 12.5 个百分点;
- pool:成分 5 只、对上 4 只(600001 / 600002 / 000004 / 920007)→ (50+40+20+2.5) ÷ 160 = 70.3125% → 70.31%。
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime
from typing import Optional

import pandas as pd
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
REPO = os.path.normpath(os.path.join(SCRIPTS, "..", "..", "..", ".."))
sys.path.insert(0, SCRIPTS)
from common import TZ_SH  # noqa: E402
from test_registry_sources import _ctx  # noqa: E402
from sources import astock_defaults as D  # noqa: E402
from sources import astock_ported as P  # noqa: E402
from sources import mappers_quant as M  # noqa: E402
from sources import quant_crowding as Q  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources._http import DataNotAvailable  # noqa: E402

REGISTRY = os.path.join(REPO, "datasources", "registry.json")

# (market, code, name, prev_close, close, amount 元) —— 8 只 A 股;后三只各缺一半的 pct 条件
_ROWS: list[tuple[str, str, str, Optional[float], Optional[float], float]] = [
    ("sh", "600001", "甲股", 10.0, 11.0, 50e8),    # +10%
    ("sh", "600002", "乙股", 10.0, 9.0, 40e8),     # −10%
    ("sh", "600003", "丙股", 10.0, 10.0, 30e8),    # 平
    ("sz", "000004", "丁股", 10.0, 10.5, 20e8),    # +5%
    ("sz", "300005", "戊股", 10.0, 9.5, 10e8),     # −5%
    ("sz", "300006", "己股", 10.0, None, 5e8),     # 收盘价没值 → pct None
    ("bj", "920007", "庚股", 0.0, 5.0, 2.5e8),     # 前收 ≤ 0 → pct None
    ("bj", "920008", "辛股", None, 5.0, 2.5e8),    # 前收没值 → pct None
]
# 号段 / 零成交该被过滤掉的行:指数、B 股、ETF、北证50、零成交
_NOISE: list[tuple[str, str, str, float, float, float]] = [
    ("sh", "000001", "上证指数", 3800.0, 3810.0, 9e11),
    ("sh", "900901", "B股", 1.0, 1.0, 9e9),
    ("sz", "300750", "零成交", 200.0, 201.0, 0.0),
    ("bj", "899050", "北证50", 1000.0, 1000.0, 9e10),
    ("sh", "510300", "沪深300ETF", 4.0, 4.0, 9e10),
]
_POOL_CODES = ("600001", "600002", "000004", "920007", "999999")


def _frame(rows: Optional[list] = None, day: str = "2026-10-09") -> pd.DataFrame:
    rows = _ROWS if rows is None else rows
    return pd.DataFrame([{"date": day, "market": m, "code": c, "name": n, "prev_close": pc, "close": cl, "amount": amt,
                          "source_url": "https://www.tdx.com.cn/x.zip"} for m, c, n, pc, cl, amt in rows + _NOISE])


def _day(monkeypatch, day: str = "2026-10-09") -> None:
    """给了日期走 review_day;today 设成次日,避开「当天 17 点后才发布」那道闸。"""
    monkeypatch.setattr(S, "review_day", lambda d: d)
    monkeypatch.setattr(S, "today_sh", lambda: "2026-10-10")


def _pool(monkeypatch, codes: tuple[str, ...] = _POOL_CODES) -> list:
    seen: list = []

    def fake(index_code: str, provider: str = "csi") -> pd.DataFrame:
        seen.append((index_code, provider))
        return pd.DataFrame([{"code": c} for c in codes])
    monkeypatch.setattr(P, "index_constituents", fake)
    return seen


def _mctx() -> dict:
    return _ctx(symbol="MARKET", market="CN", source="tdx+csindex+calc", ep={"id": "quant_market_crowding"})


# ================================================================ 取数层
class TestBuild:
    def test_hand_computed_readings(self, monkeypatch):
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame())
        _day(monkeypatch)
        seen = _pool(monkeypatch)
        r = Q.build_market_crowding("2026-10-09")
        assert seen == [("399303", "cni")], "风格池走国证 provider(_official_index_members 只认 csi / cni)"
        assert (r["date"], r["source_url"], r["total_traded"], r["total_amount"]) == ("2026-10-09", "https://www.tdx.com.cn/x.zip", 8, 160e8)
        assert r["top_share"] == {"p1": 31.25, "p5": 31.25, "p10": 31.25}
        assert r["hhi"] == 0.216309 and r["effective_n"] == 4.6 and r["gini"] == 0.4727
        assert r["breadth"] == {"up": 2, "down": 2, "flat": 1, "no_pct": 3, "up_share": 40.0, "amount_up_share": 43.75}
        assert r["leadership_spread"] == {"value": 12.5, "top_n": 1, "rest_n": 7, "note": None}
        assert r["pool"] == {"index_code": "399303", "index_name": "国证2000", "available": True,
                             "members": 5, "matched": 4, "amount_share": 70.31, "reason": None}
        assert "换手" not in json.dumps(r, ensure_ascii=False), "盘后包没有换手率字段,结果里不该出现"

    def test_top_k_ceiling(self):
        assert Q._top_k(8, 0.1) == 1 and Q._top_k(10, 0.1) == 1 and Q._top_k(30, 0.1) == 3
        assert Q._top_k(5200, 0.01) == 52 and Q._top_k(105, 0.05) == 6 and Q._top_k(1, 0.1) == 1

    def test_pool_failure_is_not_fatal(self, monkeypatch):
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame())
        _day(monkeypatch)

        def boom(index_code: str, provider: str = "csi") -> pd.DataFrame:
            raise RuntimeError("国证官网 502 " + "x" * 300)
        monkeypatch.setattr(P, "index_constituents", boom)
        r = Q.build_market_crowding("2026-10-09")
        assert r["pool"]["available"] is False and len(r["pool"]["reason"]) == 120 and r["pool"]["reason"].startswith("国证官网 502")
        assert (r["pool"]["members"], r["pool"]["matched"], r["pool"]["amount_share"]) == (None, None, None)
        assert r["hhi"] == 0.216309 and r["top_share"]["p1"] == 31.25, "池失败,集中度读数照出"

    def test_no_a_share_rows(self, monkeypatch):
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame(rows=[]))
        _day(monkeypatch)
        with pytest.raises(DataNotAvailable, match="没有 A 股成交记录"):
            Q.build_market_crowding("2026-10-09")

    def test_all_zero_amount(self, monkeypatch):
        zero = [(m, c, n, pc, cl, 0.0) for m, c, n, pc, cl, _ in _ROWS]
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame(rows=zero))
        _day(monkeypatch)
        with pytest.raises(DataNotAvailable, match="没有 A 股成交记录"):
            Q.build_market_crowding("2026-10-09")

    def test_package_date_must_match(self, monkeypatch):
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame(day="2026-10-08"))
        _day(monkeypatch)
        with pytest.raises(DataNotAvailable, match="不是 2026-10-09"):
            Q.build_market_crowding("2026-10-09")

    def test_today_before_publish_hour(self, monkeypatch):
        monkeypatch.setattr(S, "review_day", lambda d: d)
        monkeypatch.setattr(S, "today_sh", lambda: "2026-10-09")
        monkeypatch.setattr(S, "now_sh", lambda: datetime(2026, 10, 9, 16, 30, tzinfo=TZ_SH))
        with pytest.raises(DataNotAvailable, match="17 点后才发布"):
            Q.build_market_crowding("2026-10-09")

    def test_default_day_uses_latest_published(self, monkeypatch):
        seen: list = []
        monkeypatch.setattr(D, "latest_trading_day", lambda h: seen.append(h) or "2026-10-09")
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame())
        _pool(monkeypatch)
        r = Q.build_market_crowding()
        assert seen == [17] and r["date"] == "2026-10-09"


# ================================================================ 映射层
class TestMapper:
    def test_shape_notes_and_computation(self, monkeypatch):
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame())
        _day(monkeypatch)
        _pool(monkeypatch)
        r = Q.build_market_crowding("2026-10-09")
        d = M.quant_market_crowding_map(r, _mctx())
        assert d.get("status") is None, "定稿日、池取到 → 不 partial"
        got = {e["field"]: e for e in d["evidence"]}
        assert set(got) == {"top1_share", "top5_share", "top10_share", "hhi", "effective_n", "gini", "up_share",
                            "amount_up_share", "leadership_spread", "pool_amount_share", "total_traded", "total_amount"}
        assert (got["top1_share"]["value"], got["top1_share"]["unit"], got["top1_share"]["period"]) == (31.25, "%", "2026-10-09")
        assert got["hhi"]["value"] == 0.216309 and got["gini"]["value"] == 0.4727
        assert got["effective_n"]["unit"] == "只" and got["leadership_spread"]["unit"] == "个百分点"
        assert (got["total_amount"]["value"], got["total_amount"]["unit"], got["total_amount"]["currency"]) == (160e8, "元", "CNY")
        assert got["total_traded"]["value"] == 8 and got["pool_amount_share"]["value"] == 70.31
        assert all(e.get("note") for e in d["evidence"]), "每条 note 写清分母 / 口径 / 来源"
        comp = d["extra"]["computation"]
        assert comp["kind"] == "computed_endpoint" and comp["library"] == "sources.quant_crowding.build_market_crowding"
        assert comp["params"] == {"date": "2026-10-09", "p_shares": [0.01, 0.05, 0.1], "decile": 0.1, "pool": "399303"}
        assert "通达信盘后包 https://www.tdx.com.cn/x.zip" in comp["note"] and "单日单源" in comp["note"] and "无换手率字段" in comp["note"]
        assert d["extra"]["date"] == "2026-10-09" and d["extra"]["result"] is r

    def test_pool_missing_is_partial(self, monkeypatch):
        monkeypatch.setattr(P, "tdx_daily_package", lambda d: _frame())
        _day(monkeypatch)

        def boom(index_code: str, provider: str = "csi") -> pd.DataFrame:
            raise RuntimeError("国证官网 404")
        monkeypatch.setattr(P, "index_constituents", boom)
        d = M.quant_market_crowding_map(Q.build_market_crowding("2026-10-09"), _mctx())
        assert d["status"] == "partial" and "国证官网 404" in d["degraded"]
        fields = {e["field"] for e in d["evidence"]}
        assert "pool_amount_share" not in fields and len(fields) == 11

    def test_empty_result_failed(self):
        d = M.quant_market_crowding_map({}, _mctx())
        assert d["status"] == "failed" and not d["evidence"] and "为空" in d["reason"]

    def test_no_evidence_failed(self):
        bare = {"date": "2026-10-09", "source_url": "https://x", "total_traded": None, "total_amount": None,
                "top_share": {}, "hhi": None, "effective_n": None, "gini": None,
                "breadth": {}, "leadership_spread": {}, "pool": {}}
        d = M.quant_market_crowding_map(bare, _mctx())
        assert d["status"] == "failed" and not d["evidence"] and "一条证据都没出" in d["reason"]


# ================================================================ 注册表
def test_registry_entry():
    reg = json.load(open(REGISTRY, encoding="utf-8"))
    e = {x["id"]: x for x in reg["endpoints"]}["quant_market_crowding"]
    assert e["layer"] == "23 量化研究"
    assert (e["module"], e["function"], e["mapper_module"], e["mapper"]) == ("quant_crowding", "build_market_crowding", "mappers_quant", "quant_market_crowding_map")
    assert e["computed"] is True and e["args"] == {"date": None} and set(e["args"]) == {"date"}
    assert e["symbol_kind"] == "none" and "cache_max_age_sec" not in e, "定稿日长期缓存,照 turnover_top 不设上限"
    assert "P_SHARES" in e["notes"] and "399303" in e["notes"] and "换手率" in e["notes"]
    assert callable(getattr(Q, e["function"])) and callable(getattr(M, e["mapper"]))
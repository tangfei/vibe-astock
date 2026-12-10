"""全市场行业分组(em_stock_industry_map):f100 分组、板块代码对名(对上 / 对不上 = None)、
停牌 pct=null 记 suspended 不填 0 不进涨跌、f100 为空归「未分组」可数、分页纪律。全程不联网。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_registry_sources import _ctx  # noqa: E402
from sources import eastmoney, mappers  # noqa: E402


def _ctx_map(**kw):
    return _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_stock_industry_map"}, **kw)


def _st(code: str, industry: str, *, pct=1.5, mcap=1e10, amount=1e9, main=1e8) -> dict:
    return {"f12": code, "f14": f"股{code}", "f2": 10.0, "f3": pct, "f6": amount, "f20": mcap, "f62": main, "f100": industry}


def _bd(code: str, name: str) -> dict:
    return {"f12": code, "f14": name}


def _map_fake(stocks: list, boards: list, *, page: int = 100, blank_after: int | None = None, board_error: bool = False):
    """假 clist:fs=行业板块清单 → 板块池,其余 → 股票池;每页实际只回 page 条。"""
    def fake(_path, params=None, headers=None, timeout=None):
        fs = str((params or {}).get("fs") or "")
        pn = int((params or {}).get("pn", 1))
        pool = boards if fs == eastmoney._BOARD_LIST_FS else stocks
        if fs == eastmoney._BOARD_LIST_FS and board_error:
            raise RuntimeError("模拟板块清单接口不通")
        if blank_after is not None and pn > blank_after:
            return {"data": {"diff": [], "total": len(pool)}}
        start = (pn - 1) * page
        return {"data": {"diff": pool[start:start + page], "total": len(pool)}}
    return fake


def test_groups_by_f100_and_matches_board_codes(monkeypatch):
    stocks = [_st("600001", "半导体", mcap=3e10), _st("600002", "半导体", mcap=1e10),
              _st("600003", "银行Ⅱ", mcap=9e10), _st("600004", "汽车零部件")]
    boards = [_bd("BK1037", "半导体"), _bd("BK0475", "银行")]
    monkeypatch.setattr(eastmoney, "_push2_json", _map_fake(stocks, boards))
    r = eastmoney.stock_industry_map()
    assert [g["industry"] for g in r["groups"]] == ["银行Ⅱ", "半导体", "汽车零部件"], "组按合计市值降序,顺序稳定"
    groups = {g["industry"]: g for g in r["groups"]}
    assert groups["半导体"]["board_code"] == "BK1037" and len(groups["半导体"]["stocks"]) == 2
    assert groups["银行Ⅱ"]["board_code"] is None, "清单里只有「银行」,名字对不上 = None,不硬凑"
    assert groups["汽车零部件"]["board_code"] is None
    assert r["board_count"] == 2 and r["total"] == 4 and r["fetched"] == 4 and r["status"] == "ok"
    assert groups["半导体"]["stocks"][0] == {"code": "600001", "name": "股600001", "pct": 1.5, "mcap": 3e10, "amount": 1e9, "main_net": 1e8, "suspended": False}


def test_suspended_pct_is_null_and_counted_separately(monkeypatch):
    """停牌 / 无报价:f3 是 "-"/None → pct=None + suspended 计数,不填 0、不进 up / down / flat。"""
    stocks = [_st("600001", "半导体", pct=2.0), _st("600002", "半导体", pct="-"),
              _st("600003", "半导体"), _st("600004", "银行Ⅱ", pct=0.0)]
    stocks[2]["f3"] = None
    monkeypatch.setattr(eastmoney, "_push2_json", _map_fake(stocks, [_bd("BK1037", "半导体")]))
    r = eastmoney.stock_industry_map()
    assert r["totals"] == {"up": 1, "down": 0, "flat": 1, "suspended": 2, "count": 4, "uncategorized": 0}
    groups = {g["industry"]: g for g in r["groups"]}
    susp = {s["code"]: s for s in groups["半导体"]["stocks"]}
    assert susp["600002"]["pct"] is None and susp["600002"]["suspended"] is True
    assert susp["600003"]["pct"] is None and susp["600003"]["suspended"] is True
    assert susp["600001"]["suspended"] is False and susp["600001"]["pct"] == 2.0
    assert r["status"] == "ok", "停牌不是分页断,不标 partial"


def test_up_down_flat_counts(monkeypatch):
    stocks = [_st("600001", "半导体", pct=3.0), _st("600002", "半导体", pct=-2.0),
              _st("600003", "半导体", pct=0.0), _st("600004", "半导体", pct=-0.01)]
    monkeypatch.setattr(eastmoney, "_push2_json", _map_fake(stocks, []))
    t = eastmoney.stock_industry_map()["totals"]
    assert (t["up"], t["down"], t["flat"], t["suspended"], t["count"]) == (1, 2, 1, 0, 4)


def test_blank_industry_goes_to_uncategorized_group(monkeypatch):
    """f100 为空:归「未分组」组,在 totals.uncategorized 里可数,不静默丢。"""
    stocks = [_st("600001", "半导体"), _st("600002", ""), _st("600003", "  ")]
    monkeypatch.setattr(eastmoney, "_push2_json", _map_fake(stocks, [_bd("BK1037", "半导体")]))
    r = eastmoney.stock_industry_map()
    names = {g["industry"] for g in r["groups"]}
    assert names == {"半导体", "未分组"}
    assert r["totals"]["uncategorized"] == 2 and r["totals"]["count"] == 3
    g = next(g for g in r["groups"] if g["industry"] == "未分组")
    assert g["board_code"] is None and len(g["stocks"]) == 2


def test_full_market_fetch_pages_to_completion(monkeypatch):
    """全市场一趟:250 只、每页实际 100 → 翻 3 页取全(翻页纪律照 board_fund_flow)。"""
    stocks = [_st(f"6{i:05d}", "半导体") for i in range(250)]
    calls: list = []

    def fake(_path, params=None, headers=None, timeout=None):
        fs = str((params or {}).get("fs") or "")
        pn = int((params or {}).get("pn", 1))
        calls.append((fs, pn))
        pool = [] if fs == eastmoney._BOARD_LIST_FS else stocks
        start = (pn - 1) * 100
        return {"data": {"diff": pool[start:start + 100], "total": len(pool)}}

    monkeypatch.setattr(eastmoney, "_push2_json", fake)
    r = eastmoney.stock_industry_map()
    assert r["total"] == 250 and r["fetched"] == 250 and r["totals"]["count"] == 250 and r["status"] == "ok"
    assert [pn for fs, pn in calls if fs == eastmoney._A_SHARE_FS] == [1, 2, 3]


def test_short_fetch_is_partial(monkeypatch):
    """分页中途断:上游 250 只只拿到 100 → partial,映射层写明原因。"""
    stocks = [_st(f"6{i:05d}", "半导体") for i in range(250)]
    monkeypatch.setattr(eastmoney, "_push2_json", _map_fake(stocks, [], blank_after=1))
    r = eastmoney.stock_industry_map()
    assert r["fetched"] == 100 and r["total"] == 250 and r["status"] == "partial"
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m["status"] == "partial"
    assert any("分页没取完" in x["reason"] and "只拿到 100" in x["reason"] for x in m["missing"])


def test_board_list_failure_keeps_groups_and_notes(monkeypatch):
    """板块清单接口不通:分组照出,板块代码留空,原因写明(不拖垮全市场、不冒充对上了)。"""
    stocks = [_st("600001", "半导体"), _st("600002", "银行Ⅱ")]
    monkeypatch.setattr(eastmoney, "_push2_json", _map_fake(stocks, [_bd("BK1037", "半导体")], board_error=True))
    r = eastmoney.stock_industry_map()
    assert len(r["groups"]) == 2 and all(g["board_code"] is None for g in r["groups"])
    assert r["board_note"] and "板块" in r["board_note"]
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m["status"] == "partial" and any("板块" in x["reason"] for x in m["missing"])
    assert m["extra"]["totals"]["count"] == 2 and len(m["extra"]["groups"]) == 2


def test_mapper_shape(monkeypatch):
    stocks = [_st("600001", "半导体", pct=2.0), _st("600002", "半导体", pct="-"), _st("600003", "银行Ⅱ", pct=-1.0)]
    monkeypatch.setattr(eastmoney, "_push2_json", _map_fake(stocks, [_bd("BK1037", "半导体")]))
    r = eastmoney.stock_industry_map()
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m.get("status") is None and not m["missing"]
    assert m["extra"]["total"] == 3 and m["extra"]["totals"]["count"] == 3
    assert m["extra"]["groups"] == r["groups"] and m["extra"]["board_count"] == 1
    by_field: dict = {}
    for e in m["evidence"]:
        by_field.setdefault(e["field"], []).append(e)
    assert by_field["industry_map_count"][0]["value"] == 3
    assert by_field["industry_map_up_count"][0]["value"] == 1 and by_field["industry_map_down_count"][0]["value"] == 1
    assert by_field["industry_map_suspended_count"][0]["value"] == 1
    got = {(e["field"], e.get("record_key")): e for e in m["evidence"]}
    assert ("industry_map_group", "BK1037") in got and got[("industry_map_group", "BK1037")]["value"] == "半导体"
    assert ("industry_map_group", "银行Ⅱ") in got, "对不上板块代码的组用行业名当 record_key"
    assert "板块代码=BK1037" in got[("industry_map_group", "BK1037")]["note"]
    assert len({e["id"] for e in m["evidence"]}) == len(m["evidence"])


def test_empty_market_map_fails():
    m = mappers.em_stock_industry_map({"groups": [], "totals": {"count": 0}, "total": 0, "fetched": 0}, _ctx_map())
    assert m["status"] == "failed" and not m["evidence"]
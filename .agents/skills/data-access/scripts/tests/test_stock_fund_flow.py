"""个股主力净额榜(em_stock_fund_flow_rank):direction / po 映射、分页纪律(pz=200 上游只回 100)、
expected 不够标 partial、缺值进 missing 不写 0、rows 截到 top_n。全程不联网(`_push2_json` 一律 monkeypatch)。"""
from __future__ import annotations

import sys
import os

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_registry_sources import _ctx  # noqa: E402
from sources import eastmoney, mappers  # noqa: E402

TOTAL = 5935   # 2026-12-10 探针:沪深京 A fs 的 total,含北交所与停牌等


def _ctx_rank(**kw):
    return _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_stock_fund_flow_rank"}, **kw)


def _stock(i: int, *, main_net=1e8, main_pct=20.0, pct=1.5, price=10.0, amount=1e9, mcap=5e10, industry="半导体") -> dict:
    return {"f12": f"60{i:04d}", "f14": f"股{i}", "f2": price, "f3": pct, "f6": amount, "f20": mcap,
            "f62": main_net, "f184": main_pct, "f66": 5e7, "f72": 5e7, "f78": -2e7, "f84": -3e7, "f100": industry}


def _rank_fake(total: int = TOTAL, *, page: int = 100, blank_after: int | None = None, calls: list | None = None):
    """假 clist:上游每页实际只回 page 条(请求 pz=200 也如此);blank_after = 第几页之后回空页。"""
    def fake(_path, params=None, headers=None, timeout=None):
        pn = int((params or {}).get("pn", 1))
        if calls is not None:
            calls.append(pn)
        if blank_after is not None and pn > blank_after:
            return {"data": {"diff": [], "total": total}}
        start = (pn - 1) * page
        return {"data": {"diff": [_stock(start + j) for j in range(page) if start + j < total], "total": total}}
    return fake


def test_direction_maps_to_po_and_validates(monkeypatch):
    seen: list = []

    def fake(_path, params=None, headers=None, timeout=None):
        seen.append(dict(params or {}))
        return {"data": {"diff": [_stock(0)], "total": 1}}

    monkeypatch.setattr(eastmoney, "_push2_json", fake)
    r = eastmoney.stock_fund_flow_rank("in", 10)
    assert r["status"] == "ok" and r["direction"] == "in" and r["rows"][0]["main_net"] == 1e8
    eastmoney.stock_fund_flow_rank("out", 10)
    assert seen[0]["po"] == "1" and seen[1]["po"] == "0", "in=净流入榜(po=1 降序)/ out=净流出榜(po=0 升序)"
    assert seen[0]["fid"] == "f62" and seen[0]["fs"] == eastmoney._A_SHARE_FS
    assert seen[0]["pz"] == "200" and seen[0]["np"] == "1" and seen[0]["fltt"] == "2" and seen[0]["invt"] == "2"
    assert seen[0]["fields"].split(",") == ["f12", "f14", "f2", "f3", "f6", "f20", "f62", "f184", "f66", "f72", "f78", "f84", "f100"]
    with pytest.raises(ValueError, match="direction"):
        eastmoney.stock_fund_flow_rank("up", 10)


def test_paging_uses_actual_page_size_not_requested_pz(monkeypatch):
    """🔴 pz=200 上游每页只回 100:页大小以第一页实际为准,250 名要翻够 3 页(照 board_fund_flow 的教训)。"""
    calls: list = []
    monkeypatch.setattr(eastmoney, "_push2_json", _rank_fake(page=100, calls=calls))
    r = eastmoney.stock_fund_flow_rank("in", 250)
    assert calls == [1, 2, 3], f"该翻 3 页,实际只请求了 {calls}"
    assert len(r["rows"]) == 250 and r["expected"] == 250 and r["status"] == "ok"
    assert [x["rank"] for x in r["rows"]] == list(range(1, 251))


def test_rows_truncated_to_top_n(monkeypatch):
    calls: list = []
    monkeypatch.setattr(eastmoney, "_push2_json", _rank_fake(page=100, calls=calls))
    r = eastmoney.stock_fund_flow_rank("in", 50)
    assert calls == [1], "第一页就够 50 名,不再翻页"
    assert len(r["rows"]) == 50 and r["expected"] == 50 and r["total"] == TOTAL


def test_short_fetch_is_partial_at_source_and_mapper(monkeypatch):
    """中途空页:上游说有 5935 只、应取 250 名,只拿到 100 → 半份,标 partial 不冒充全榜。"""
    monkeypatch.setattr(eastmoney, "_push2_json", _rank_fake(page=100, blank_after=1))
    r = eastmoney.stock_fund_flow_rank("in", 250)
    assert len(r["rows"]) == 100 and r["expected"] == 250 and r["status"] == "partial"
    m = mappers.em_stock_fund_flow_rank(r, _ctx_rank())
    assert m["status"] == "partial"
    assert any("分页中途断了" in x["reason"] and "只拿到 100" in x["reason"] for x in m["missing"])


def test_missing_values_go_to_missing_not_zero(monkeypatch):
    """f62 为 "-"/None、价格 / 行业没给:进 missing,不写成 0;有值的照常出证据。"""
    def fake(_path, params=None, headers=None, timeout=None):
        bad = _stock(1, main_net="-")
        worse = _stock(2, main_net=None, price=None, industry="")
        return {"data": {"diff": [_stock(0), bad, worse], "total": 3}}

    monkeypatch.setattr(eastmoney, "_push2_json", fake)
    r = eastmoney.stock_fund_flow_rank("in", 10)
    m = mappers.em_stock_fund_flow_rank(r, _ctx_rank())
    assert m["status"] == "partial"
    assert [e["value"] for e in m["evidence"] if e["field"] == "main_net"] == [1e8], "没取到的那只不出证据,更不写 0"
    missing = {(x["field"], x["reason"]) for x in m["missing"]}
    assert ("main_net", "第 2 名 600001:主力净额没取到") in missing
    assert ("main_net", "第 3 名 600002:主力净额没取到") in missing
    assert ("price", "第 3 名 600002:价格没取到") in missing
    assert ("industry", "第 3 名 600002:行业(f100)没取到") in missing


def test_mapper_evidence_shape(monkeypatch):
    monkeypatch.setattr(eastmoney, "_push2_json", _rank_fake(page=100))
    r = eastmoney.stock_fund_flow_rank("in", 100)
    m = mappers.em_stock_fund_flow_rank(r, _ctx_rank(args={"top_n": 100}))
    assert m.get("status") is None and not m["missing"]
    by_field: dict = {}
    for e in m["evidence"]:
        by_field.setdefault(e["field"], []).append(e)
    assert len(by_field["main_net"]) == 100 and {e["unit"] for e in by_field["main_net"]} == {"元"}
    first = next(e for e in by_field["main_net"] if e["record_key"] == "600000")
    assert first["value"] == 1e8 and first["currency"] == "CNY"
    assert "行业=半导体" in first["note"] and "净流入榜第 1 名" in first["note"] and f"全市场 {TOTAL} 只" in first["note"]
    assert {e["unit"] for e in by_field["main_pct"]} == {"%"} and {e["unit"] for e in by_field["change_pct"]} == {"%"}
    assert {e["unit"] for e in by_field["price"]} == {"元"} and {e["unit"] for e in by_field["industry"]} == {"text"}
    assert m["extra"]["direction"] == "in" and m["extra"]["returned"] == 100 and m["extra"]["total"] == TOTAL
    assert len({e["id"] for e in m["evidence"]}) == len(m["evidence"]), "record_key=代码,同日多条不撞 id"


def test_direction_falls_back_to_ctx_args(monkeypatch):
    monkeypatch.setattr(eastmoney, "_push2_json", _rank_fake(total=10, page=10))
    r = eastmoney.stock_fund_flow_rank("out", 5)
    r.pop("direction")
    m = mappers.em_stock_fund_flow_rank(r, _ctx_rank(args={"direction": "out"}))
    assert m["extra"]["direction"] == "out"
    assert any("净流出榜" in (e["note"] or "") for e in m["evidence"])


def test_empty_rank_fails():
    m = mappers.em_stock_fund_flow_rank({"rows": [], "total": 0, "expected": None, "direction": "in"}, _ctx_rank())
    assert m["status"] == "failed" and not m["evidence"]
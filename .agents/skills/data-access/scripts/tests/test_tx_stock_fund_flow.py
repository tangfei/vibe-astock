"""个股主力净额榜 · 腾讯 getBoardRankList 备源(tx_stock_fund_flow_rank):direction → direct、count=200 单请求 /
top_n>200 才翻页(offset 按已取行数推进)、万 → 元 / 亿 → 元 换算、main_pct 除零与缺值留 None、
停牌 / 北交所 zljlr=0.00 照实、code != 0 抛错、mapper 复用 em_stock_fund_flow_rank(行业全缺 → partial + 缺行业理由)。
全程不联网(`http_get` 一律 monkeypatch)。"""
from __future__ import annotations

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_registry_sources import _ctx  # noqa: E402
from sources import mappers, tencent  # noqa: E402


def _ctx_rank(**kw):
    return _ctx(symbol="MARKET", market="CN", source="tencent", ep={"id": "tx_stock_fund_flow_rank"}, **kw)


class _Resp:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


def _tx(i: int, *, code=None, zljlr="179893.93", turnover="896000.0", zsz="500.0", zdf="10.0", zxj="12.34", volume="80000.0") -> dict:
    """getBoardRankList 单条:字段全是字符串;默认值取 2026-12-11 实测(四川长虹 zljlr=179893.93 万,main_pct≈20.07)。"""
    return {"code": code or f"sh60{i:04d}", "name": f"股{i}", "zdf": zdf, "zxj": zxj, "zljlr": zljlr,
            "turnover": turnover, "zsz": zsz, "volume": volume}


def _rank_fake(pool: list, *, page: int = 200, calls: list | None = None, blank_after: int | None = None, code: int = 0):
    """假 getBoardRankList:offset 翻页;page = 每页实际回条数(上限 200);blank_after = offset ≥ 它 × page 回空页;
    code != 0 = 上游错(带 msg 抛错,不静默当空)。"""
    def fake(url, params=None, headers=None, timeout=None):
        p = params or {}
        if calls is not None:
            calls.append(dict(p))
        if code != 0:
            return _Resp({"code": code, "msg": "模拟上游错"})
        off = int(p.get("offset") or 0)
        if blank_after is not None and off >= blank_after * page:
            return _Resp({"code": 0, "data": {"total": len(pool), "rank_list": []}})
        return _Resp({"code": 0, "data": {"total": len(pool), "rank_list": pool[off:off + page]}})
    return fake


def test_direction_maps_to_direct_and_validates(monkeypatch):
    """in → 净流入榜(direct=down)/ out → 净流出榜(direct=up);sort_type=netMainIn、board_code=aStock;
    top_n ≤ 200 单请求(注册表默认 top_n=100)。"""
    calls: list = []
    monkeypatch.setattr(tencent, "http_get", _rank_fake([_tx(0)], calls=calls))
    r = tencent.stock_fund_flow_rank("in", 100)
    assert calls[0]["board_code"] == "aStock" and calls[0]["sort_type"] == "netMainIn" and calls[0]["direct"] == "down"
    assert calls[0]["count"] == "200" and calls[0]["offset"] == "0" and len(calls) == 1
    assert r["direction"] == "in" and r["status"] == "ok" and r["rows"][0]["main_net"] == pytest.approx(179893.93 * 1e4)
    tencent.stock_fund_flow_rank("out", 100)
    assert calls[1]["direct"] == "up"
    with pytest.raises(ValueError, match="direction"):
        tencent.stock_fund_flow_rank("up", 10)


def test_units_wan_and_yi_to_yuan_and_main_pct(monkeypatch):
    """zljlr / turnover 万元 × 1e4 → 元;zsz 亿元 × 1e8 → 元;main_pct = zljlr / turnover × 100(实测 20.07 一线)。"""
    monkeypatch.setattr(tencent, "http_get", _rank_fake([_tx(0)]))
    row = tencent.stock_fund_flow_rank("in", 10)["rows"][0]
    assert row == {"rank": 1, "code": "600000", "name": "股0", "industry": None,
                   "price": 12.34, "change_pct": 10.0, "amount": pytest.approx(896000.0 * 1e4),
                   "mcap": pytest.approx(500.0 * 1e8), "main_net": pytest.approx(179893.93 * 1e4),
                   "main_pct": pytest.approx(round(179893.93 / 896000.0 * 100, 4))}
    assert row["industry"] is None, "腾讯没有 f100:行业留 None,视图打「缺行业」badge"


def test_bare_codes_and_bj_zero_as_is(monkeypatch):
    """代码去前缀成裸六位;北交所 zljlr=0.00 照实(不掩、也不改成 None);停牌 zxj=0.00 → price 照实 0。
    行形状严格镜像东财版:不多加 suspended 字段(东财行没有,停牌由视图按 pct 判)。"""
    pool = [_tx(0, code="bj430047", zljlr="0.00"),
            _tx(1, code="sh600001", zxj="0.00"),
            _tx(2, code="600002")]  # 无前缀原样
    monkeypatch.setattr(tencent, "http_get", _rank_fake(pool))
    rows = {x["code"]: x for x in tencent.stock_fund_flow_rank("in", 10)["rows"]}
    assert set(rows) == {"430047", "600001", "600002"}
    assert rows["430047"]["main_net"] == 0.0
    assert rows["600001"]["price"] == 0.0, "zxj=0.00 照实(停牌由视图按 pct 判,不靠额外字段)"
    assert all("suspended" not in x for x in rows.values()), "镜像东财行:东财版没有 suspended"


def test_main_net_and_pct_none_when_values_missing(monkeypatch):
    """zljlr "-" / 缺失 → main_net None 不填 0;turnover 为 0 → main_pct None(除零不当 0)。"""
    pool = [_tx(0, turnover="0.00"), _tx(1, zljlr="-", turnover="")]
    monkeypatch.setattr(tencent, "http_get", _rank_fake(pool))
    rows = tencent.stock_fund_flow_rank("in", 10)["rows"]
    assert rows[0]["main_pct"] is None and rows[0]["main_net"] == pytest.approx(179893.93 * 1e4)
    assert rows[1]["main_net"] is None and rows[1]["main_pct"] is None


def test_paging_offsets_advance_by_fetched_rows(monkeypatch):
    """top_n > 200 才翻页:500 只取 250 名 → offset 0 / 200 两页;页大小以第一页实际为准。"""
    pool = [_tx(i) for i in range(500)]
    calls: list = []
    monkeypatch.setattr(tencent, "http_get", _rank_fake(pool, calls=calls))
    r = tencent.stock_fund_flow_rank("in", 250)
    assert [c["offset"] for c in calls] == ["0", "200"], "offset 按已取行数推进"
    assert len(r["rows"]) == 250 and r["expected"] == 250 and r["status"] == "ok"
    assert [x["rank"] for x in r["rows"]] == list(range(1, 251))


def test_short_page_stops_and_marks_partial(monkeypatch):
    """中途空页:上游 350 只、应取 300 名,只拿到 200 → 半份,标 partial 不冒充全榜。"""
    pool = [_tx(i) for i in range(350)]
    monkeypatch.setattr(tencent, "http_get", _rank_fake(pool, blank_after=1))
    r = tencent.stock_fund_flow_rank("in", 300)
    assert len(r["rows"]) == 200 and r["expected"] == 300 and r["status"] == "partial"


def test_upstream_error_code_raises(monkeypatch):
    """code != 0:带 msg 抛错,不静默当空榜(失败理由由取数器写进信封)。"""
    monkeypatch.setattr(tencent, "http_get", _rank_fake([], code=500))
    with pytest.raises(RuntimeError, match="code=500"):
        tencent.stock_fund_flow_rank("in", 10)


def test_mapper_reuse_industry_missing_is_partial(monkeypatch):
    """mapper 复用 em_stock_fund_flow_rank:record_key = 裸代码、单位元;腾讯没有 f100 →
    行业逐条记缺(视图打「缺行业」badge),status = partial;北交所 main_net=0.0 照实出证据。"""
    pool = [_tx(0), _tx(1, code="bj430047", zljlr="0.00")]
    monkeypatch.setattr(tencent, "http_get", _rank_fake(pool))
    r = tencent.stock_fund_flow_rank("in", 10)
    m = mappers.em_stock_fund_flow_rank(r, _ctx_rank(args={"direction": "in", "top_n": 10}))
    assert m["status"] == "partial"
    reasons = {x["reason"] for x in m["missing"]}
    assert any("600000:行业(f100)没取到" in x for x in reasons) and any("430047:行业(f100)没取到" in x for x in reasons)
    nets = {e["record_key"]: e for e in m["evidence"] if e["field"] == "main_net"}
    assert nets["600000"]["value"] == pytest.approx(179893.93 * 1e4) and nets["600000"]["unit"] == "元"
    assert nets["430047"]["value"] == 0.0, "北交所 zljlr=0.00 是读到的 0,照实出证据"
    note = nets["600000"]["note"]
    assert "行业没取到" in note and "净流入榜第 1 名" in note and "全市场 2 只" in note
    assert m["extra"]["direction"] == "in" and m["extra"]["total"] == 2 and m["extra"]["returned"] == 2


def test_empty_rank_fails_at_mapper():
    m = mappers.em_stock_fund_flow_rank({"rows": [], "total": 0, "expected": None, "direction": "in"}, _ctx_rank())
    assert m["status"] == "failed" and not m["evidence"]
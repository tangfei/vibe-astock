"""全市场行业分组 · 腾讯 hy2 备源(tx_industry_map):hy2 板块清单 → 逐板成分(并发 + 礼貌间隔)→ aStock 全市场扫描
join 未分组;停牌 zxj=0.00 → pct=None 记 suspended 不填 0、不进涨跌;翻页漂移按代码去重;板块成分失败 → board_note
写明原因、不冒充对上了、不打 partial;扫描截断 → partial 且 totals.count 报实际拿到;mapper 复用 em_stock_industry_map。
全程不联网(`http_get` monkeypatch,礼貌间隔的 sleep 换成 shim)。"""
from __future__ import annotations

import os
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_registry_sources import _ctx  # noqa: E402
from sources import mappers, tencent  # noqa: E402


def _ctx_map(**kw):
    return _ctx(symbol="MARKET", market="CN", source="tencent", ep={"id": "tx_industry_map"}, **kw)


class _Resp:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class _NoWait:
    """礼貌间隔 shim:monotonic 照常,sleep 不真等(0.2s / 板没必要在测试里真睡)。"""

    def monotonic(self):
        return time.monotonic()

    def sleep(self, _s):
        return None


def _pt(code: str, name: str) -> dict:
    return {"code": code, "name": name}


def _st(code: str, *, zdf="1.5", zxj="10.0", zsz="50.0", turnover="5000.0", name=None) -> dict:
    """排行接口单条(成分 / 扫描同构):字段全是字符串;默认市值 50 亿、成交额 5000 万、涨幅 1.5%。"""
    return {"code": code, "name": name or f"股{code}", "zdf": zdf, "zxj": zxj, "zsz": zsz,
            "turnover": turnover, "volume": "1000.0", "zljlr": "0.00"}


def _map_fake(boards: list, members: dict, scan: list, *, page: int = 200,
              fail_boards: frozenset = frozenset(), blank_scan_after: int | None = None, calls: list | None = None):
    """假排行接口按 params 路由:board_type=hy2 → 板块清单;board_code=aStock → 全市场扫描;其余 → 板块成分。
    fail_boards 里的板块成分一律抛错(试重试链与 board_note);blank_scan_after = 扫描第几页之后回空页。"""
    def fake(url, params=None, headers=None, timeout=None):
        p = params or {}
        if calls is not None:
            calls.append((p.get("board_type"), p.get("board_code"), p.get("offset")))
        if p.get("board_type") == "hy2":
            off = int(p.get("offset") or 0)
            return _Resp({"code": 0, "data": {"total": len(boards), "rank_list": boards[off:off + page]}})
        bc = str(p.get("board_code") or "")
        off = int(p.get("offset") or 0)
        if bc == "aStock":
            if blank_scan_after is not None and off >= blank_scan_after * page:
                return _Resp({"code": 0, "data": {"total": len(scan), "rank_list": []}})
            return _Resp({"code": 0, "data": {"total": len(scan), "rank_list": scan[off:off + page]}})
        if bc in fail_boards:
            raise RuntimeError("模拟板块成分接口不通")
        rows = members.get(bc) or []
        return _Resp({"code": 0, "data": {"total": len(rows), "rank_list": rows[off:off + page]}})
    return fake


@pytest.fixture(autouse=True)
def _no_pace_sleep(monkeypatch):
    monkeypatch.setattr(tencent, "time", _NoWait())


def test_groups_from_hy2_boards_and_uncategorized_join(monkeypatch):
    """hy2 板块 → 组(board_code = pt 代码);扫描里不在任何板块成分的(北交所等)归「未分组」,可数、不静默丢。
    组按合计市值降序、同市值按只数再按名字 —— 与东财源同一套稳定排序。"""
    boards = [_pt("pt001", "半导体"), _pt("pt002", "银行")]
    members = {"pt001": [_st("sh600001", zsz="80.0"), _st("sz300308", zsz="20.0")],
               "pt002": [_st("sh601398", zsz="900.0")]}
    scan = [_st("sh600001"), _st("sz300308"), _st("sh601398"), _st("bj430047"), _st("bj832149")]
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, members, scan))
    r = tencent.industry_map()
    assert [g["industry"] for g in r["groups"]] == ["银行", "半导体", "未分组"], "银行 900 亿 > 半导体 100 亿 > 未分组 100 亿(名字序)"
    groups = {g["industry"]: g for g in r["groups"]}
    assert groups["半导体"]["board_code"] == "pt001" and len(groups["半导体"]["stocks"]) == 2
    assert groups["银行"]["board_code"] == "pt002"
    assert groups["未分组"]["board_code"] is None
    assert {s["code"] for s in groups["未分组"]["stocks"]} == {"430047", "832149"}
    assert groups["半导体"]["stocks"][0] == {"code": "600001", "name": "股sh600001", "pct": 1.5,  # 代码去前缀,名称原样
                                             "mcap": 80.0 * 1e8, "amount": 5000.0 * 1e4, "suspended": False}
    assert r["board_count"] == 2 and r["total"] == 5 and r["fetched"] == 5 and r["status"] == "ok"
    assert r["totals"] == {"up": 5, "down": 0, "flat": 0, "suspended": 0, "count": 5, "uncategorized": 2}


def test_suspended_and_missing_pct_are_null_not_zero(monkeypatch):
    """停牌 / 无报价(zxj=0.00)与 zdf 缺失 → pct=None 记 suspended:不填 0、不进 up / down / flat;停牌不是分页断,不标 partial。"""
    boards = [_pt("pt001", "半导体")]
    members = {"pt001": [_st("sh600001", zdf="2.0"), _st("sh600002", zxj="0.00", zdf="0.00"),
                         _st("sh600003", zdf="-"), _st("sh600004", zdf="0.00")]}
    scan = [m for rows in members.values() for m in rows]
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, members, scan))
    r = tencent.industry_map()
    t = r["totals"]
    assert (t["up"], t["down"], t["flat"], t["suspended"], t["count"]) == (1, 0, 1, 2, 4)
    susp = {s["code"]: s for s in next(g for g in r["groups"] if g["industry"] == "半导体")["stocks"]}
    assert susp["600002"]["pct"] is None and susp["600002"]["suspended"] is True
    assert susp["600003"]["pct"] is None and susp["600003"]["suspended"] is True, "zdf 缺失 → None,同样不填 0"
    assert susp["600001"]["pct"] == 2.0 and susp["600004"]["pct"] == 0.0
    assert r["status"] == "ok"


def test_dedupe_drift_and_totals_count_dedupes_population(monkeypatch):
    """按主力净额排的列表盘中会动:同板成分重复 = 漂移产物,去重不数两次;同一只落两个板块,涨跌计数只数一次。"""
    boards = [_pt("pt001", "半导体"), _pt("pt002", "银行")]
    members = {"pt001": [_st("sh600001", zdf="2.0"), _st("sh600001", zdf="2.0"), _st("sh600002", zdf="-1.0")],
               "pt002": [_st("sh600001", zdf="2.0"), _st("sh601398", zdf="0.5")]}
    scan = [_st("sh600001"), _st("sh600002"), _st("sh601398")]
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, members, scan))
    r = tencent.industry_map()
    groups = {g["industry"]: g for g in r["groups"]}
    assert len(groups["半导体"]["stocks"]) == 2, "同板重复条目去重"
    assert {s["code"] for s in groups["银行"]["stocks"]} == {"600001", "601398"}
    t = r["totals"]
    assert (t["up"], t["down"], t["flat"], t["suspended"], t["count"], t["uncategorized"]) == (2, 1, 0, 0, 3, 0)


def test_board_failure_goes_to_board_note_not_partial(monkeypatch):
    """单板块成分没取到:重试后仍失败 → board_note 写明原因,该板块不出组、成分落进未分组;
    扫描是完整的 → status 仍 ok(板块失败不是分页截断);映射层把 board_note 记成缺。"""
    boards = [_pt("pt001", "半导体"), _pt("pt002", "电子元件")]
    members = {"pt001": [_st("sh600001")]}
    scan = [_st("sh600001"), _st("sz002138"), _st("bj430047")]
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, members, scan, fail_boards=frozenset({"pt002"})))
    r = tencent.industry_map()
    assert r["status"] == "ok"
    assert r["board_note"] and "电子元件" in r["board_note"] and "成分清单没取到" in r["board_note"] and "未分组" in r["board_note"]
    names = {g["industry"] for g in r["groups"]}
    assert names == {"半导体", "未分组"}, "成分没取到的板块不出组,不冒充对上了"
    uncat = {s["code"] for s in next(g for g in r["groups"] if g["industry"] == "未分组")["stocks"]}
    assert uncat == {"002138", "430047"}
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m["status"] == "partial"
    assert any("成分清单没取到" in x["reason"] for x in m["missing"])


def test_board_truncation_goes_to_board_note_not_silent(monkeypatch):
    """成分页中途断(声明 total 5 只、实际只有 3 只、每页最多回 2 条):board_note 如实写「只拿到 3/5」,
    缺的落进未分组;拿到的 3 只照进组。扫描完整 → status 仍 ok(成分断页是 board_note 的事,与单板块失败同纪律);
    映射层把 board_note 记成缺 —— 半份成分不冒充全份。"""
    boards = [_pt("pt001", "半导体")]
    rows3 = [_st("sh600001"), _st("sh600002"), _st("sh600003")]
    scan = rows3 + [_st("sh600004"), _st("sh600005")]

    def fake(url, params=None, headers=None, timeout=None):
        p = params or {}
        if p.get("board_type") == "hy2":
            return _Resp({"code": 0, "data": {"total": 1, "rank_list": boards}})
        bc = str(p.get("board_code") or "")
        off = int(p.get("offset") or 0)
        if bc == "aStock":
            return _Resp({"code": 0, "data": {"total": len(scan), "rank_list": scan[off:off + 200]}})
        # 成分页:声明 total=5,实际只有 3 条、每页最多回 2 条 → 第二页短,翻页断在半路
        return _Resp({"code": 0, "data": {"total": 5, "rank_list": rows3[off:off + 2]}})

    monkeypatch.setattr(tencent, "http_get", fake)
    r = tencent.industry_map()
    assert r["status"] == "ok", "扫描完整,最终总体够声明总数 —— 断页不改 status,理由写 board_note"
    assert r["board_note"] and "只拿到 3/5" in r["board_note"] and "未分组" in r["board_note"]
    groups = {g["industry"]: g for g in r["groups"]}
    assert len(groups["半导体"]["stocks"]) == 3, "拿到的 3 只照进组"
    assert {s["code"] for s in groups["未分组"]["stocks"]} == {"600004", "600005"}, "断掉的两只落进未分组,不静默丢"
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m["status"] == "partial"
    assert any("只拿到 3/5" in x["reason"] for x in m["missing"])


def test_scan_truncation_is_partial_and_count_reports_fetched(monkeypatch):
    """扫描被截断:上游 250 只只拿到 200 → status=partial;totals.count 报实际拿到(去重后总体),
    映射层「上游共 250 只,只拿到 N 只」的理由才读得通。"""
    boards = [_pt("pt001", "半导体")]
    members = {"pt001": [_st(f"sh6{i:04d}") for i in range(10)]}
    scan = [_st(f"sz{i:05d}") for i in range(250)]
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, members, scan, blank_scan_after=1))
    r = tencent.industry_map()
    assert r["status"] == "partial" and r["total"] == 250 and r["fetched"] == 200
    t = r["totals"]
    assert t["count"] == 210 and t["uncategorized"] == 200, "板块 10 只 + 扫描 200 只 = 210,不冒充上游的 250"
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m["status"] == "partial"
    assert any("分页没取完" in x["reason"] and "上游共 250 只" in x["reason"] and "只拿到 210 只" in x["reason"] for x in m["missing"])


def test_scan_drift_compensated_by_board_pages_is_ok(monkeypatch):
    """盘中 netMainIn 排序漂移:aStock 扫描去重后短一截(声明 250 只、扫描只拿到 200),但板块成分页恰好
    补上漏的 50 只 —— 最终总体 = 声明总数 → status ok、count 声明上游总数。
    (旧口径按扫描单独判,会误报 partial,理由还写成「上游共 250 只,只拿到 250 只」那种自相矛盾 —— 2026-12-11 盘中实测抓到。)"""
    boards = [_pt("pt001", "半导体")]
    members = {"pt001": [_st(f"sz{i:05d}") for i in range(200, 250)]}
    scan = [_st(f"sz{i:05d}") for i in range(250)]
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, members, scan, blank_scan_after=1))
    r = tencent.industry_map()
    assert r["status"] == "ok" and r["fetched"] == 200 and r["total"] == 250
    t = r["totals"]
    assert t["count"] == 250 and t["uncategorized"] == 200
    assert len(next(g for g in r["groups"] if g["industry"] == "半导体")["stocks"]) == 50
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m.get("status") is None and not m["missing"]


def test_pt_boards_page_by_offset(monkeypatch):
    """hy2 板块清单超一页(实测 124 个,一页够;超 200 按 offset 翻页),按代码排序返回。"""
    boards = [_pt(f"pt{i:04d}", f"板块{i}") for i in range(250)]
    calls: list = []
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, {}, [], calls=calls))
    got = tencent._tx_pt_boards()
    assert len(got) == 250 and got[0] == ("pt0000", "板块0")
    assert [c[2] for c in calls if c[0] == "hy2"] == ["0", "200"]


def test_mapper_shape_and_group_evidence(monkeypatch):
    """mapper 复用 em_stock_industry_map:整份分组进 extra.groups;证据 = 总只数 + 涨跌停家数 + 每组一条
    (record_key = pt 代码;未分组用行业名)。"""
    boards = [_pt("pt001", "半导体")]
    members = {"pt001": [_st("sh600001", zdf="2.0"), _st("sh600002", zxj="0.00", zdf="0.00")]}
    scan = [_st("sh600001"), _st("sh600002"), _st("bj832149")]
    monkeypatch.setattr(tencent, "http_get", _map_fake(boards, members, scan))
    r = tencent.industry_map()
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m.get("status") is None and not m["missing"]
    assert m["extra"]["groups"] == r["groups"] and m["extra"]["board_count"] == 1
    assert m["extra"]["total"] == 3 and m["extra"]["totals"]["count"] == 3
    by_field: dict = {}
    for e in m["evidence"]:
        by_field.setdefault(e["field"], []).append(e)
    assert by_field["industry_map_count"][0]["value"] == 3
    assert by_field["industry_map_up_count"][0]["value"] == 2 and by_field["industry_map_suspended_count"][0]["value"] == 1
    got = {e["record_key"]: e for e in by_field["industry_map_group"]}
    assert got["pt001"]["value"] == "半导体" and "板块代码=pt001;2 只" in got["pt001"]["note"]
    assert "未分组" in got and got["未分组"]["value"] == "未分组", "未分组组用行业名当 record_key"
    assert len({e["id"] for e in m["evidence"]}) == len(m["evidence"])


def test_empty_market_fails_at_mapper():
    """上游一只都没回:源照实给空,映射层判 failed —— 不产出「0 只云图」。"""
    r = {"groups": [], "totals": {"count": 0}, "total": 0, "fetched": 0, "board_count": 0}
    m = mappers.em_stock_industry_map(r, _ctx_map())
    assert m["status"] == "failed" and not m["evidence"]
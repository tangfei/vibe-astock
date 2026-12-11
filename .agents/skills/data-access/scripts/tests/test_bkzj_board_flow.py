"""板块资金流榜 · getbkzj 备源(em_board_fund_flow_bkzj):days → 请求 key / period、行形状镜像 board_fund_flow、
这个接口不给的字段(板块涨跌% / 净占比)留 None 不填 0、rc != 0 与连接失败走重试链、行数少于 expected 映射层标 partial。
全程不联网(`em` 一律 monkeypatch)。"""
from __future__ import annotations

import os
import sys

import pytest
import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_registry_sources import _ctx  # noqa: E402
from sources import eastmoney, mappers  # noqa: E402


def _ctx_board(**kw):
    return _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_board_fund_flow_bkzj"}, **kw)


def _bk(i: int, *, net=1.044e10) -> dict:
    """getbkzj 单条:f12 板块代码 / f14 板块名 / f62 今日 / f164 5 日 / f174 10 日主力净额(元)。
    默认值取 2026-12-11 clist 故障期间的实测读数(电子 f62=104.4 亿,与 clist 通道同日一致)。"""
    return {"f12": f"BK{i:04d}", "f13": 90 + i % 3, "f14": f"板块{i}", "f62": net, "f164": net * 5, "f174": net * 10}


class _Resp:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


def _bkzj_fake(total: int = 496, rows: list | None = None, fail_times: int = 0, rc: int = 0):
    """假 getbkzj:一次请求全回(496 个板块,无需翻页纪律)。fail_times = 前几次抛连接错(试重试链);
    rc != 0 = 上游没回 0,数据不作数。fake.sent 收 (url, params, headers) 供断言请求形状。"""
    n = [0]
    sent: list = []

    def fake(url, params=None, headers=None, timeout=None):
        n[0] += 1
        sent.append((url, dict(params or {}), dict(headers or {})))
        if n[0] <= fail_times:
            raise requests.exceptions.ConnectionError("模拟连接失败")
        if rc:
            return _Resp({"rc": rc, "data": None})
        diff = rows if rows is not None else [_bk(i) for i in range(total)]
        return _Resp({"rc": 0, "data": {"total": total, "diff": diff}})

    fake.sent = sent
    return fake


def test_days_maps_to_request_key_and_period(monkeypatch):
    """days = 1 / 5 / 10 → key = f62 / f164 / f174 → period = today / 5d / 10d;板块 fs 与 clist 同构;只要 UA。"""
    fake = _bkzj_fake(total=1, rows=[_bk(0)])
    monkeypatch.setattr(eastmoney, "em", fake)
    r1 = eastmoney.board_fund_flow_bkzj("1")
    url, params, headers = fake.sent[0]
    assert url == eastmoney._BKZJ_URL
    assert params == {"key": "f62", "code": eastmoney._BKZJ_BOARD["industry"]}
    assert headers.get("User-Agent"), "getbkzj 只要 UA、不要 cookie"
    assert r1["period"] == "today" and r1["rows"][0]["main_net"] == 1.044e10

    r5 = eastmoney.board_fund_flow_bkzj("5", board_type="concept")
    assert fake.sent[1][1] == {"key": "f164", "code": eastmoney._BKZJ_BOARD["concept"]}
    assert r5["period"] == "5d" and r5["board_type"] == "concept"

    r10 = eastmoney.board_fund_flow_bkzj("10")
    assert fake.sent[2][1]["key"] == "f174" and r10["period"] == "10d"
    assert r10["rows"][0]["main_net"] == 1.044e11, "10 日榜读 f174,不是 f62"

    eastmoney.board_fund_flow_bkzj(1)  # int days → str,注册表 / 命令行传数也接得住
    with pytest.raises(ValueError, match="days"):
        eastmoney.board_fund_flow_bkzj("3")
    with pytest.raises(ValueError, match="board_type"):
        eastmoney.board_fund_flow_bkzj("1", board_type="sw")


def test_row_shape_mirrors_board_fund_flow_and_absent_fields_stay_none(monkeypatch):
    """行形状镜像 board_fund_flow(mapper 复用 em_board_fund_flow);getbkzj 不给板块涨跌% / 净占比 → 留 None,不填 0。"""
    monkeypatch.setattr(eastmoney, "em", _bkzj_fake(total=3, rows=[_bk(0), _bk(1), _bk(2)]))
    r = eastmoney.board_fund_flow_bkzj("1", top_n=2)
    assert r["rows"][0] == {"rank": 1, "name": "板块0", "code": "BK0000", "change_pct": None,
                            "main_net": 1.044e10, "main_pct": None, "leader": ""}
    assert len(r["rows"]) == 2 and r["expected"] == 2 and r["total"] == 3
    assert r["board_type"] == "industry" and r["period"] == "today"


def test_main_net_none_when_upstream_gives_no_number(monkeypatch):
    """f62 为 "-" / 缺失:main_net = None,不当 0 —— 取不到的写明没取到,不显示成 0。"""
    bad = _bk(0)
    bad["f62"] = "-"
    worse = _bk(1)
    worse["f62"] = None
    monkeypatch.setattr(eastmoney, "em", _bkzj_fake(total=2, rows=[bad, worse]))
    r = eastmoney.board_fund_flow_bkzj("1")
    assert [x["main_net"] for x in r["rows"]] == [None, None]


def test_retry_chain_and_failure_reasons(monkeypatch):
    """连接失败重试(retries=2 → 共 3 次),第 3 次成功照常出数;全失败抛最后一个异常;rc != 0 同样当失败。"""
    fake = _bkzj_fake(fail_times=2)
    monkeypatch.setattr(eastmoney, "em", fake)
    r = eastmoney.board_fund_flow_bkzj("1")
    assert len(r["rows"]) == 496 and len(fake.sent) == 3, "前两次连接失败,第三次成功"

    always = _bkzj_fake(fail_times=3)
    monkeypatch.setattr(eastmoney, "em", always)
    with pytest.raises(requests.exceptions.ConnectionError):
        eastmoney.board_fund_flow_bkzj("1")
    assert len(always.sent) == 3, "retries=2 → 共试 3 次,全失败才抛(失败理由由取数器写进信封)"

    monkeypatch.setattr(eastmoney, "em", _bkzj_fake(rc=101))
    with pytest.raises(RuntimeError, match="rc=101"):
        eastmoney.board_fund_flow_bkzj("1")


def test_mapper_reuse_evidence_and_partial(monkeypatch):
    """mapper 复用 em_board_fund_flow:record_key = industry|代码、字段 board_main_net_today、单位元;
    没给的字段不出证据。上游说 496 个只回 300 → 半份,映射层标 partial 不冒充全榜。"""
    monkeypatch.setattr(eastmoney, "em", _bkzj_fake(total=496))
    r = eastmoney.board_fund_flow_bkzj("1", top_n=500)
    m = mappers.em_board_fund_flow(r, _ctx_board(args={"days": "1"}))
    assert m.get("status") is None and not m["missing"]
    assert m["extra"] == {"board_type": "industry", "period": "today", "total": 496}
    nets = [e for e in m["evidence"] if e["field"] == "board_main_net_today"]
    assert len(nets) == 496 and {e["unit"] for e in nets} == {"元"}
    first = nets[0]
    assert first["record_key"] == "industry|BK0000" and first["value"] == 1.044e10
    assert "板块0" in first["note"] and "排名 1" in first["note"]
    fields = {e["field"] for e in m["evidence"]}
    assert "board_main_pct_today" not in fields and "board_change_pct_today" not in fields, "接口没给的字段不出证据,更不填 0"

    monkeypatch.setattr(eastmoney, "em", _bkzj_fake(total=496, rows=[_bk(i) for i in range(300)]))
    r2 = eastmoney.board_fund_flow_bkzj("1", top_n=500)
    m2 = mappers.em_board_fund_flow(r2, _ctx_board())
    assert m2["status"] == "partial"
    assert any("上游共 496 个板块" in x["reason"] and "只拿到 300" in x["reason"] for x in m2["missing"])


def test_empty_board_list_fails_at_mapper():
    m = mappers.em_board_fund_flow({"rows": [], "board_type": "industry", "period": "today", "total": 0, "expected": None}, _ctx_board())
    assert m["status"] == "failed" and not m["evidence"]
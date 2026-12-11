"""东财 7x24 快讯原文链接离线测试:源行 url 构造(finance.eastmoney.com/a/<code>.html) + mapper note 形状。不访问网络。

页面(/intel/telegraph)靠 note 里的 "url=" 判断条目能不能点开原文;
url 固定在 extra_keys 最后一位,前端按结尾锚定取它,其余当摘要(见 web lib/telegraph.ts,与财联社同形状)。"""
from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from sources import eastmoney, mappers  # noqa: E402


def _ctx():
    return {"script": "em_global_news", "symbol": "MARKET", "market": "CN", "source": "eastmoney",
            "endpoint": "np-weblist.eastmoney.com/comm/web/getFastNewsList", "as_of": None, "raw_ref": None, "raws": [],
            "args": {"limit": 50}, "ep": {"id": "em_global_news"}}


def test_em_global_news_rows_build_article_url(monkeypatch):
    """数字 code → finance.eastmoney.com/a/<code>.html(12-11 spark 实测 200 直达);缺 code / 非数字 → 空 url(页面渲染成纯文字,不假装有链接)。"""
    monkeypatch.setattr(eastmoney, "em_json", lambda url, **kw: {"data": {"fastNewsList": [
        {"code": "202612113953470026", "title": "WTI原油期货价格跌4.80%", "summary": "某摘要正文", "showTime": "2026-12-11 16:12:30"},
        {"code": "abc", "title": "非数字 code", "summary": "摘要2", "showTime": "2026-12-11 16:11:37"},
        {"title": "没有 code", "summary": "摘要3", "showTime": "2026-12-11 16:10:19"},
    ]}})
    rows = eastmoney.eastmoney_global_news(5)
    assert rows[0]["url"] == "https://finance.eastmoney.com/a/202612113953470026.html"
    assert rows[0]["title"] == "WTI原油期货价格跌4.80%" and rows[0]["summary"] == "某摘要正文"
    assert rows[0]["time"] == "2026-12-11 16:12:30"
    assert rows[1]["url"] == ""
    assert rows[2]["url"] == "" and rows[2]["title"] == "没有 code"


def test_em_global_news_rows_keep_summary_truncation(monkeypatch):
    """summary 截 200 字符的既有纪律不因加 url 改变。"""
    monkeypatch.setattr(eastmoney, "em_json", lambda url, **kw: {"data": {"fastNewsList": [
        {"code": "202612113953470026", "title": "长摘要", "summary": "长" * 300, "showTime": "2026-12-11 16:12:30"},
    ]}})
    rows = eastmoney.eastmoney_global_news(5)
    assert len(rows[0]["summary"]) == 200


def test_em_global_news_map_note_carries_url():
    """note = "summary=…; url=…"(url 在最后);没有 url 的条目不带 url= 键 —— 与财联社同形状,telegraphNote 同一套解析。"""
    rows = [
        {"title": "WTI原油期货价格跌4.80%", "summary": "摘要开头", "time": "2026-12-11 16:12:30", "url": "https://finance.eastmoney.com/a/202612113953470026.html"},
        {"title": "没原文链接", "summary": "摘要", "time": "2026-12-11 16:11:37", "url": ""},
    ]
    out = mappers.em_global_news(rows, _ctx())
    assert out.get("status") is None
    evs = out["evidence"]
    assert evs[0]["note"] == "summary=摘要开头; url=https://finance.eastmoney.com/a/202612113953470026.html"
    assert evs[0]["field"] == "market_news_title" and evs[0]["period"] == "2026-12-11"
    assert evs[0]["record_key"].startswith("2026-12-11 16:12:30|WTI原油期货价格跌4.80%")
    assert "url=" not in (evs[1].get("note") or "")
    assert out["extra"]["count"] == 2
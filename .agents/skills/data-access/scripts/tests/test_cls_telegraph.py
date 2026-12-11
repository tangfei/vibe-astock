"""财联社电报原文链接离线测试:源行 url 构造(detail/<id>) + mapper note 形状。不访问网络。

页面(/intel/telegraph)靠 note 里的 "url=" 判断条目能不能点开原文;
url 固定在 extra_keys 最后一位,前端按结尾锚定取它,其余当摘要(见 web lib/telegraph.ts)。"""
from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from sources import cls, mappers_cn  # noqa: E402


def _ctx():
    return {"script": "cls_telegraph", "symbol": "MARKET", "market": "CN", "source": "cls",
            "endpoint": "cls.cn/v1/roll/get_roll_list", "as_of": None, "raw_ref": None, "raws": [],
            "args": {"limit": 50}, "ep": {"id": "cls_telegraph"}}


def test_cls_telegraph_rows_build_detail_url(monkeypatch):
    """数字 id → www.cls.cn/detail/<id>;缺 id / 非数字 id → 空 url(页面渲染成纯文字,不假装有链接)。
    不用接口自带的 shareurl:api3.cls.cn/share/article/… 直接打开是「出错了」页(12-11 spark 实测)。"""
    monkeypatch.setattr(cls, "http_json", lambda url, **kw: {"data": {"roll_data": [
        {"id": "2559445", "ctime": 1796959235, "title": "某快讯", "content": "正文", "brief": "简讯",
         "shareurl": "https://api3.cls.cn/share/article/2559445?os=web"},
        {"id": "abc", "ctime": 1796959235, "title": "非数字 id", "content": "正文2", "brief": "简讯2"},
        {"id": "", "ctime": None, "title": "", "brief": "只有简讯", "content": ""},
    ]}})
    rows = cls.cls_telegraph(5)
    assert rows[0]["url"] == "https://www.cls.cn/detail/2559445"
    assert rows[0]["title"] == "某快讯" and rows[0]["content"] == "正文"
    assert rows[0]["time"].startswith("20") and len(rows[0]["time"]) == 19
    assert rows[1]["url"] == ""
    assert rows[2]["url"] == "" and rows[2]["title"] == "只有简讯" and rows[2]["time"] == ""


def test_cls_telegraph_map_note_carries_url():
    """note = "content=…; url=…"(url 在最后);没有 url 的条目不带 url= 键 —— 前端据此决定点不点得开。"""
    rows = [
        {"title": "某快讯", "content": "正文开头", "time": "2026-12-11 11:20:35", "url": "https://www.cls.cn/detail/2559445"},
        {"title": "没原文链接", "content": "正文", "time": "2026-12-11 11:19:00", "url": ""},
    ]
    out = mappers_cn.cls_telegraph_map(rows, _ctx())
    assert out.get("status") is None
    evs = out["evidence"]
    assert evs[0]["note"] == "content=正文开头; url=https://www.cls.cn/detail/2559445"
    assert evs[0]["field"] == "market_news_title" and evs[0]["period"] == "2026-12-11"
    assert evs[0]["record_key"].startswith("2026-12-11 11:20:35|某快讯")
    assert "url=" not in (evs[1].get("note") or "")
    assert out["extra"]["count"] == 2
"""风格池窗口收益与超额(quant_style_snapshot)。全程不联网:腾讯指数日 K 全用替身。

小样本手算对照 —— 5 个公共交易日(2026-11-30..12-04),WINDOWS 替成 (1, 2, 4):
- 基准沪深300 [100, 100, 100, 100, 120];中证500 [100, 100, 100, 120, 150];
  中证1000 [100, 100, 80, 100, 100];国证2000 缺 12-02(4 个公共日)。
- 中证500:w1 收益 25%(超额 5 个百分点)、w2 / w4 = 50%(30);
- 中证1000:w1 = 0%(−20)、w2 = 25%(5)、w4 = 0%(−20);
- 国证2000:w4 公共日不够 → null + 说明;w2 = 50%(30)、w1 = 25%(5)。
映射层用手搭 result(不动常数):证据字段按 结果行 × 窗口 生成(ret_<code>_w<窗口> / spread_<code>_w<窗口>),
单风格取不到 → degraded + partial;settled=False → partial;池空 → failed。"""
from __future__ import annotations

import os
import sys

import pandas as pd
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.dirname(HERE)
sys.path.insert(0, SCRIPTS)
from test_registry_sources import _ctx  # noqa: E402
from sources import astock_ported as P  # noqa: E402
from sources import mappers_quant as M  # noqa: E402
from sources import quant_style as Q  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources._http import DataNotAvailable  # noqa: E402

DATES = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
CLOSES = {"sh000300": [100, 100, 100, 100, 120], "sh000905": [100, 100, 100, 120, 150],
          "sh000852": [100, 100, 80, 100, 100]}
URL = "https://web.ifzq.gtimg.cn/app/Candle.html"


def _frame(code: str, closes: list, dates=None) -> pd.DataFrame:
    ds = DATES if dates is None else dates
    return pd.DataFrame([{"date": d, "open": c, "high": c, "low": c, "close": c,
                          "code": code, "source_url": URL} for d, c in zip(ds, closes)])


def _world_399303() -> pd.DataFrame:
    return _frame("sz399303", [100, 100, 120, 150], dates=[DATES[0], DATES[1], DATES[3], DATES[4]])


def _stub(monkeypatch, frames: dict) -> None:
    def fake(code, period="day", count=320, **kw):
        if code not in frames:
            raise RuntimeError(f"stub:{code} 没有数据")
        f = frames[code]
        if isinstance(f, Exception):
            raise f
        return f
    monkeypatch.setattr(P, "tencent_kline", fake)


def _today(monkeypatch, day: str = "2026-12-05") -> None:
    monkeypatch.setattr(S, "today_sh", lambda: day)


def _windows_small(monkeypatch) -> None:
    monkeypatch.setattr(Q, "WINDOWS", (1, 2, 4))


def _base_frames() -> dict:
    return {code: _frame(code, closes) for code, closes in CLOSES.items()} | {"sz399303": _world_399303()}


def _mctx() -> dict:
    return _ctx(symbol="MARKET", market="CN", source="tencent+calc", ep={"id": "quant_style_snapshot"})


# ================================================================ 取数层
class TestBuild:
    def test_hand_computed_pool(self, monkeypatch):
        _stub(monkeypatch, _base_frames())
        _today(monkeypatch)
        _windows_small(monkeypatch)
        r = Q.build_style_snapshot()
        assert (r["date"], r["settled"], r["windows"], r["common_days"]) == ("2026-12-04", True, [1, 2, 4], 5)
        assert r["benchmark"] == {"code": "sh000300", "name": "沪深300"}
        assert r["source_url"] == URL and r["calc_version"]
        by = {row["code"]: row for row in r["pool"]}
        assert [row["code"] for row in r["pool"]] == ["sh000905", "sh000852", "sz399303"]
        a = by["sh000905"]
        assert (a["available"], a["reason"], a["as_of"]) == (True, None, "2026-12-04")
        w = {x["window"]: x for x in a["windows"]}
        assert (w[1]["ret_pct"], w[1]["spread_pp"]) == (25.0, 5.0)
        assert (w[2]["ret_pct"], w[2]["spread_pp"]) == (50.0, 30.0)
        assert (w[4]["ret_pct"], w[4]["spread_pp"]) == (50.0, 30.0)
        b = {x["window"]: x for x in by["sh000852"]["windows"]}
        assert (b[1]["ret_pct"], b[1]["spread_pp"]) == (0.0, -20.0)
        assert (b[2]["ret_pct"], b[2]["spread_pp"]) == (25.0, 5.0)
        c = {x["window"]: x for x in by["sz399303"]["windows"]}
        assert by["sz399303"]["available"] is True
        assert (c[4]["ret_pct"], c[4]["spread_pp"]) == (None, None) and "4" in c[4]["note"] and "5" in c[4]["note"]
        assert (c[2]["ret_pct"], c[2]["spread_pp"]) == (50.0, 30.0)

    def test_one_style_failure_is_not_fatal(self, monkeypatch):
        frames = _base_frames()
        frames["sh000852"] = RuntimeError("腾讯日 K 502")
        _stub(monkeypatch, frames)
        _today(monkeypatch)
        _windows_small(monkeypatch)
        r = Q.build_style_snapshot()
        by = {row["code"]: row for row in r["pool"]}
        assert by["sh000852"]["available"] is False and "腾讯日 K 502" in by["sh000852"]["reason"]
        assert all(x["ret_pct"] is None for x in by["sh000852"]["windows"])
        assert by["sh000905"]["available"] is True and by["sz399303"]["available"] is True

    def test_benchmark_failure_raises(self, monkeypatch):
        frames = _base_frames()
        frames["sh000300"] = RuntimeError("腾讯日 K 404")
        _stub(monkeypatch, frames)
        with pytest.raises(DataNotAvailable, match="基准"):
            Q.build_style_snapshot()

    def test_benchmark_empty_frame_raises(self, monkeypatch):
        frames = _base_frames()
        frames["sh000300"] = pd.DataFrame()
        _stub(monkeypatch, frames)
        with pytest.raises(DataNotAvailable, match="基准"):
            Q.build_style_snapshot()

    def test_benchmark_too_short_raises_specific_reason(self, monkeypatch):
        """基准日 K 取到了但不足 2 天(not_meaningful):rows 全空 —— 具体原因(基准是谁、
        只有几天)要直达端点与页面,不退化成映射层的通用「一条证据都没出」。"""
        frames = _base_frames()
        frames["sh000300"] = _frame("sh000300", [120], dates=[DATES[0]])
        _stub(monkeypatch, frames)
        with pytest.raises(DataNotAvailable, match="只有 1 天"):
            Q.build_style_snapshot()

    def test_unsettled_when_last_bar_is_today(self, monkeypatch):
        _stub(monkeypatch, _base_frames())
        _today(monkeypatch, "2026-12-04")   # 末根就是今天 → 盘中,数字还会变
        _windows_small(monkeypatch)
        assert Q.build_style_snapshot()["settled"] is False

    def test_duplicate_dates_raise(self, monkeypatch):
        frames = _base_frames()
        dup = _frame("sh000905", [100, 100, 100, 120, 150])
        frames["sh000905"] = pd.concat([dup, dup.tail(1)], ignore_index=True)
        _stub(monkeypatch, frames)
        _today(monkeypatch)
        _windows_small(monkeypatch)
        with pytest.raises(DataNotAvailable, match="拒绝输入"):
            Q.build_style_snapshot()


# ================================================================ 映射层
_RESULT = {
    "date": "2026-12-04", "settled": True, "windows": [1, 2],
    "benchmark": {"code": "sh000300", "name": "沪深300"}, "common_days": 5,
    "pool": [
        {"code": "sh000905", "name": "中证500", "available": True, "reason": None, "as_of": "2026-12-04",
         "windows": [{"window": 1, "ret_pct": 25.0, "spread_pp": 5.0, "note": None},
                     {"window": 2, "ret_pct": 50.0, "spread_pp": 30.0, "note": None}]},
        {"code": "sh000852", "name": "中证1000", "available": True, "reason": None, "as_of": "2026-12-04",
         "windows": [{"window": 1, "ret_pct": 0.0, "spread_pp": -20.0, "note": None},
                     {"window": 2, "ret_pct": None, "spread_pp": None,
                      "note": "日期对齐后公共交易日只有 4 个(窗口 2 需要 3 个)"}]},
        {"code": "sz399303", "name": "国证2000", "available": False, "reason": "腾讯日 K 没取到", "as_of": None,
         "windows": [{"window": 1, "ret_pct": None, "spread_pp": None, "note": "腾讯日 K 没取到"}]},
    ],
    "source_url": URL, "calc_version": "0.6.0",
}


class TestMapper:
    def test_shape_notes_and_computation(self):
        d = M.quant_style_snapshot_map(_RESULT, _mctx())
        assert d["status"] == "partial", "单风格取不到 → degraded → partial"
        got = {e["field"]: e for e in d["evidence"]}
        assert set(got) == {"ret_sh000905_w1", "spread_sh000905_w1", "ret_sh000905_w2", "spread_sh000905_w2",
                            "ret_sh000852_w1", "spread_sh000852_w1"}
        assert (got["ret_sh000905_w1"]["value"], got["ret_sh000905_w1"]["unit"],
                got["ret_sh000905_w1"]["period"]) == (25.0, "%", "2026-12-04")
        assert got["spread_sh000852_w1"]["value"] == -20.0 and got["spread_sh000852_w1"]["unit"] == "个百分点"
        assert all(e.get("note") for e in d["evidence"]), "每条 note 写清窗口 / 对齐口径 / 来源"
        assert "国证2000" in d["degraded"] and "腾讯日 K 没取到" in d["degraded"], "单风格取不到 → degraded 写清是谁、为什么"
        comp = d["extra"]["computation"]
        assert comp["kind"] == "computed_endpoint" and comp["library"] == "sources.quant_style.build_style_snapshot"
        assert comp["params"] == {"windows": [1, 2], "pool": ["sh000905", "sh000852", "sz399303"],
                                  "kline_count": Q.KLINE_COUNT}
        assert URL in comp["note"]
        assert d["extra"]["date"] == "2026-12-04" and d["extra"]["result"] is _RESULT

    def test_unsettled_is_partial(self):
        r = dict(_RESULT, settled=False)
        d = M.quant_style_snapshot_map(r, _mctx())
        assert d["status"] == "partial" and d["degraded"]

    def test_empty_result_failed(self):
        d = M.quant_style_snapshot_map({}, _mctx())
        assert d["status"] == "failed" and not d["evidence"] and "为空" in d["reason"]

    def test_no_evidence_failed(self):
        bare = dict(_RESULT, pool=[])
        d = M.quant_style_snapshot_map(bare, _mctx())
        assert d["status"] == "failed" and not d["evidence"] and "一条" in d["reason"]
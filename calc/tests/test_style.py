"""style.py 纯函数测试:风格池窗口收益与超额(手算 fixture)+ 日期对齐 + 输入域 + 四舍五入钉住 + CLI。

手算对照 —— 5 个公共交易日(2026-11-30..12-04),windows=(1, 2, 4):
- 基准 sh000300 收盘 [100, 100, 100, 100, 120]:w1 = 120/100−1 = 20%(w2 / w4 同,窗口两端都取公共日);
- 风格甲 sh000905 [100, 100, 100, 120, 150]:w1 = 150/120−1 = 25%(超额 5 个百分点),w2 = w4 = 150/100−1 = 50%(超额 30);
- 风格乙 sh000852 [100, 100, 80, 100, 100]:w1 = w4 = 0%(超额 −20),w2 = 100/80−1 = 25%(超额 5);
- 风格丙 sz399303 缺 12-02(与基准只剩 4 个公共日):w4 公共日不够(要 5 个)→ null + 说明;
  w2 = 150/100−1 = 50%(基准同窗 120/100−1 = 20%,超额 30),w1 = 150/120−1 = 25%(超额 5)。
窗口收益 % =(公共日末根收盘 ÷ 往前 w 个公共日收盘 − 1)× 100,两条序列都按各自的公共日对齐取数;
超额(个百分点)= 风格窗口收益 − 基准同窗口收益;收益 / 超额四舍五入到 4 位;
行按 code 排、基准不出行;窗口收益是历史事实,不是信号、不荐股(口径见 SPEC.md §2f)。"""
from __future__ import annotations

import json
import os
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from calc import style  # noqa: E402
from calc.tests.test_formulas import assert_contract  # noqa: E402

CLI = os.path.join(ROOT, "calc", "cli.py")
DATES = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
BENCH = "sh000300"
WINDOWS = (1, 2, 4)


def _rows(code: str, closes: list, dates=None) -> list:
    ds = DATES if dates is None else dates
    return [{"code": code, "date": d, "close": c} for d, c in zip(ds, closes)]


def _world() -> list:
    return (_rows(BENCH, [100, 100, 100, 100, 120])
            + _rows("sh000905", [100, 100, 100, 120, 150])
            + _rows("sh000852", [100, 100, 80, 100, 100]))


def _row_of(out: dict, code: str) -> dict:
    return next(r for r in out["details"]["rows"] if r["code"] == code)


def _win(row: dict, w: int) -> dict:
    return next(x for x in row["windows"] if x["window"] == w)


def _cli(*args):
    p = subprocess.run([sys.executable, CLI, *args], capture_output=True, text=True, encoding="utf-8")
    return p.returncode, json.loads(p.stdout)


# ---------------------------------------------------------------- 手算 fixture

def test_hand_computed_returns_and_spreads():
    out = style.style_returns(_world(), BENCH, WINDOWS)
    assert_contract(out)
    assert out["status"] == "ok", out
    d = out["details"]
    assert d["benchmark"] == BENCH and d["windows"] == [1, 2, 4]
    assert d["date"] == DATES[-1] and d["common_days"] == 5
    assert [r["code"] for r in d["rows"]] == ["sh000852", "sh000905"]   # 按 code 排,基准不出行
    a = _row_of(out, "sh000905")
    assert a["available"] is True and a["reason"] is None and a["as_of"] == DATES[-1]
    assert _win(a, 1)["ret_pct"] == 25.0 and _win(a, 1)["spread_pp"] == 5.0
    assert _win(a, 2)["ret_pct"] == 50.0 and _win(a, 2)["spread_pp"] == 30.0
    assert _win(a, 4)["ret_pct"] == 50.0 and _win(a, 4)["spread_pp"] == 30.0
    b = _row_of(out, "sh000852")
    assert _win(b, 1)["ret_pct"] == 0.0 and _win(b, 1)["spread_pp"] == -20.0
    assert _win(b, 2)["ret_pct"] == 25.0 and _win(b, 2)["spread_pp"] == 5.0
    assert _win(b, 4)["ret_pct"] == 0.0 and _win(b, 4)["spread_pp"] == -20.0
    assert all(x["note"] is None for r in d["rows"] for x in r["windows"])


def test_missing_day_aligns_on_common_dates():
    rows = _world() + _rows("sz399303", [100, 100, 120, 150],
                            dates=[DATES[0], DATES[1], DATES[3], DATES[4]])
    out = style.style_returns(rows, BENCH, WINDOWS)
    assert out["status"] == "ok"
    c = _row_of(out, "sz399303")
    assert c["available"] is True and c["as_of"] == DATES[-1]
    w4 = _win(c, 4)
    assert w4["ret_pct"] is None and w4["spread_pp"] is None
    assert w4["note"] and "4" in w4["note"] and "5" in w4["note"]      # 公共日只有 4 个,窗口 4 要 5 个
    assert _win(c, 2)["ret_pct"] == 50.0 and _win(c, 2)["spread_pp"] == 30.0
    assert _win(c, 1)["ret_pct"] == 25.0 and _win(c, 1)["spread_pp"] == 5.0


def test_one_day_and_disjoint_styles_are_unavailable():
    rows = (_world()
            + _rows("sz399303", [120], dates=[DATES[-1]])
            + _rows("sh999999", [100, 110, 120], dates=["2026-11-25", "2026-11-26", "2026-11-27"]))
    out = style.style_returns(rows, BENCH, WINDOWS)
    assert out["status"] == "ok"
    one = _row_of(out, "sz399303")
    assert one["available"] is False and one["reason"] and one["as_of"] == DATES[-1]
    assert all(x["ret_pct"] is None and x["spread_pp"] is None for x in one["windows"])
    dis = _row_of(out, "sh999999")
    assert dis["available"] is False and dis["reason"] and dis["as_of"] is None
    assert all(x["ret_pct"] is None and x["spread_pp"] is None for x in dis["windows"])


def test_benchmark_too_short_is_not_meaningful():
    out = style.style_returns(_rows(BENCH, [100]) + _rows("sh000905", [100, 120]), BENCH, WINDOWS)
    assert_contract(out)
    assert out["status"] == "not_meaningful"
    assert out["value"] is None and out["reason"]
    assert out["details"]["common_days"] == 1 and out["details"]["rows"] == []


def test_no_style_codes_is_ok_with_empty_rows():
    out = style.style_returns(_rows(BENCH, [100, 100, 100, 100, 120]), BENCH, WINDOWS)
    assert out["status"] == "ok"
    assert out["details"]["rows"] == []


def test_rounding_pinned_to_four_decimals():
    rows = _rows(BENCH, [100] * 5) + _rows("sh000905", [100, 100, 100, 100, 107.7777])
    out = style.style_returns(rows, BENCH, (1,))
    w = _win(_row_of(out, "sh000905"), 1)
    assert w["ret_pct"] == 7.7777 and w["spread_pp"] == 7.7777


def test_input_order_does_not_matter():
    rows = _world()
    out1 = style.style_returns(rows, BENCH, WINDOWS)
    out2 = style.style_returns(list(reversed(rows)), BENCH, WINDOWS)
    assert out1 == out2


# ---------------------------------------------------------------- 输入域

@pytest.mark.parametrize("rows, bench, windows, frag", [
    ([], BENCH, WINDOWS, "非空"),                                             # 空输入
    ("不是列表", BENCH, WINDOWS, ""),
    (BENCH, BENCH, WINDOWS, ""),                                              # rows 是字符串也当非法
    ([{"date": DATES[0], "close": 100}], BENCH, WINDOWS, "code"),             # 缺 code
    ([{"code": "", "date": DATES[0], "close": 100}], BENCH, WINDOWS, "code"),
    ([{"code": BENCH, "date": "2026-13-99", "close": 100}], BENCH, WINDOWS, "date"),   # 非法日历日
    ([{"code": BENCH, "date": "2026-12-1", "close": 100}], BENCH, WINDOWS, "date"),    # 非 YYYY-MM-DD
    ([{"code": BENCH, "date": DATES[0], "close": 0}], BENCH, WINDOWS, ""),              # 收盘价非正
    ([{"code": BENCH, "date": DATES[0], "close": "一百"}], BENCH, WINDOWS, ""),          # 收盘价不是数(_num 收数值字符串,不收中文)
    ([{"code": BENCH, "date": DATES[0], "close": True}], BENCH, WINDOWS, ""),           # 布尔不是数
    ([{"code": BENCH, "date": DATES[0], "close": 100},
      {"code": BENCH, "date": DATES[0], "close": 101}], BENCH, WINDOWS, "重复"),         # 重复 (code, date)
    (_rows(BENCH, [100]), "", WINDOWS, "benchmark"),                          # 基准为空
    (_rows(BENCH, [100]), "sh000905", WINDOWS, "benchmark"),                  # 基准不在输入里
    (_world(), BENCH, (), "windows"),                                         # windows 为空
    (_world(), BENCH, [0], "windows"),
    (_world(), BENCH, [1.5], "windows"),
    (_world(), BENCH, [True], "windows"),
    (_world(), BENCH, [1001], "windows"),
    (_world(), BENCH, "20", "windows"),
])
def test_error_domain(rows, bench, windows, frag):
    out = style.style_returns(rows, bench, windows)
    assert_contract(out)
    assert out["status"] == "error", out
    assert out["value"] is None and out["reason"]
    if frag:
        assert frag in out["reason"], out


# ---------------------------------------------------------------- CLI

def test_cli_style_returns():
    args = {"rows": _world(), "benchmark": BENCH, "windows": list(WINDOWS)}
    rc, out = _cli("style_returns", "--args", json.dumps(args), "--evidence", "ev-abc001")
    assert rc == 0, out
    assert out["output"]["status"] == "ok"
    assert out["calculation_id"].startswith("calc-")
    rows = {r["code"]: r for r in out["output"]["details"]["rows"]}
    assert _win(rows["sh000905"], 1)["spread_pp"] == 5.0
    # 同参同身份;改窗口 → 身份变
    rc2, out2 = _cli("style_returns", "--args", json.dumps(args), "--evidence", "ev-abc001")
    assert out2["calculation_id"] == out["calculation_id"]
    rc3, out3 = _cli("style_returns", "--args", json.dumps({**args, "windows": [1, 2]}), "--evidence", "ev-abc001")
    assert out3["calculation_id"] != out["calculation_id"]
    # 空输入 → error,退出码 3
    rc4, out4 = _cli("style_returns", "--args",
                     json.dumps({"rows": [], "benchmark": BENCH, "windows": list(WINDOWS)}))
    assert rc4 == 3 and out4["output"]["status"] == "error"
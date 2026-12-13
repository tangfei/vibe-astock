"""tpo.py 纯函数测试:桶宽 / 字母顺序钉住 + 三组手算 fixture(网格 / POC / 价值区域 / IB / HVN / LVN / 缺口)+ 输入域 + CLI。"""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from calc import tpo  # noqa: E402
from calc.tests.test_formulas import assert_contract  # noqa: E402

CLI = os.path.join(ROOT, "calc", "cli.py")


def _bar(hm: str, lo: float, hi: float) -> dict:
    return {"time": hm, "low": lo, "high": hi}


# ---------------------------------------------------------------- 纯函数钉住

def test_nice_bucket_width_pinned():
    assert tpo.nice_bucket_width(0.80 / 26) == 0.05        # fixture A:0.030769 → 0.05
    assert tpo.nice_bucket_width(0.05) == 0.05              # 恰在整档上不被噪声推过
    assert tpo.nice_bucket_width(0.05 * (1 + 1e-12)) == 0.05  # 相对容差吸收浮点噪声
    assert tpo.nice_bucket_width(0.08) == 0.1
    assert tpo.nice_bucket_width(0.024) == 0.025
    assert tpo.nice_bucket_width(0.0026) == 0.005
    assert tpo.nice_bucket_width(1.0) == 1.0
    assert tpo.nice_bucket_width(1.1) == 2.0
    assert tpo.nice_bucket_width(7.3) == 10.0
    with pytest.raises(Exception):
        tpo.nice_bucket_width(0.0)
    with pytest.raises(Exception):
        tpo.nice_bucket_width(-1.0)


def test_column_letter_pinned():
    assert tpo.column_letter(0) == "A" and tpo.column_letter(25) == "Z"
    assert tpo.column_letter(26) == "a" and tpo.column_letter(51) == "z"
    assert tpo.column_letter(52) == "AA" and tpo.column_letter(53) == "AB"
    assert tpo.column_letter(78) == "BA"                    # j=26 → 26//26=1, 26%26=0
    assert tpo.column_letter(727) == "ZZ"
    for bad in (-1, 728, True, 1.5):
        with pytest.raises(Exception):
            tpo.column_letter(bad)


# ---------------------------------------------------------------- fixture A(自动桶宽)
# 6 根 m5(09:35..10:00);日低 9.80 / 日高 10.60 → 振幅 0.80,0.80/26 ≈ 0.0308 → 桶宽 0.05,原点 9.80,共 17 行。
# 各根覆盖行(行号 = floor(价/0.05) − 196):A 0..6、B 3..10、C 4..8、D 5..13、E 8..16、F 6..11;字母共 44。
# 每行字母数:[1,1,1,2,3,4,5,4,5,4,4,3,2,2,1,1,1]。
# POC:行 6 与行 8 并列 5;日中点 10.20;行 6 中点 10.125(差 0.075)、行 8 中点 10.225(差 0.025)→ POC 行 8,字母 B C D E F。
# VA:target = ceil(0.7×44) = 31;自 8 逐行扩(并列先上侧):9、10、7、6、5、11、4 → 行 [4..11] 共 32 ≥ 31;
#     val = 9.80+4×0.05 = 10.00,vah = 9.80+12×0.05 = 10.40,coverage = 32/44。
# IB(30):首根 09:35 → 界 10:05,6 根全入;高 10.60 / 低 9.80。IB(15):界 09:50,A..D 四根;高 10.45 / 低 9.80。
# HVN:均值 44/17 ≈ 2.588,×1.5 = 3.88 → 字母数 ≥ 3.88 的行 5,6,7,8,9,10。LVN:≤ 2.588×0.5 = 1.29 → 字母数 1 的行 0,1,2,14,15,16。无零字母行 → 缺口 []。
A_BARS = [
    _bar("09:35", 9.80, 10.10),
    _bar("09:40", 9.95, 10.30),
    _bar("09:45", 10.00, 10.20),
    _bar("09:50", 10.05, 10.45),
    _bar("09:55", 10.20, 10.60),
    _bar("10:00", 10.10, 10.35),
]


def test_fixture_a_auto_bucket_full_profile():
    out = tpo.tpo_profile(A_BARS, "元")
    assert_contract(out)
    assert out["status"] == "ok"
    d = out["details"]
    assert d["bucket"] == pytest.approx(0.05) and d["bucket_mode"] == "auto"
    assert d["base"] == pytest.approx(9.80)
    assert len(d["rows"]) == 17
    assert d["row_counts"] == [1, 1, 1, 2, 3, 4, 5, 4, 5, 4, 4, 3, 2, 2, 1, 1, 1]
    assert d["total_letters"] == 44
    assert [c["letter"] for c in d["columns"]] == ["A", "B", "C", "D", "E", "F"]
    assert [c["time"] for c in d["columns"]] == ["09:35", "09:40", "09:45", "09:50", "09:55", "10:00"]
    poc = d["poc"]
    assert poc["idx"] == 8 and poc["count"] == 5
    assert poc["mid"] == pytest.approx(10.225)
    assert poc["letters"] == ["B", "C", "D", "E", "F"]
    assert out["value"] == pytest.approx(10.225) and out["unit"] == "元"
    va = d["value_area"]
    assert (va["lo_idx"], va["hi_idx"]) == (4, 11)
    assert va["val"] == pytest.approx(10.00) and va["vah"] == pytest.approx(10.40)
    assert va["letters"] == 32 and va["target"] == 31
    assert va["coverage"] == pytest.approx(32 / 44)
    assert d["ib"]["bars"] == 6 and d["ib"]["high"] == pytest.approx(10.60) and d["ib"]["low"] == pytest.approx(9.80)
    assert d["hvn_rows"] == [5, 6, 7, 8, 9, 10]
    assert d["lvn_rows"] == [0, 1, 2, 14, 15, 16]
    assert d["gaps"] == []
    assert d["day"] == {"low": pytest.approx(9.80), "high": pytest.approx(10.60), "mid": pytest.approx(10.20),
                        "first_time": "09:35", "last_time": "10:00"}


def test_fixture_a_ib_window_15_minutes():
    out = tpo.tpo_profile(A_BARS, "元", ib_minutes=15)
    assert out["status"] == "ok"
    ib = out["details"]["ib"]
    assert ib["bars"] == 4 and ib["first_time"] == "09:35" and ib["minutes"] == 15
    assert ib["high"] == pytest.approx(10.45) and ib["low"] == pytest.approx(9.80)


def test_fixture_a_va_pct_one_covers_whole_grid():
    out = tpo.tpo_profile(A_BARS, "元", va_pct=1.0)
    va = out["details"]["value_area"]
    assert (va["lo_idx"], va["hi_idx"]) == (0, 16) and va["letters"] == 44
    assert va["val"] == pytest.approx(9.80) and va["vah"] == pytest.approx(10.65)


# ---------------------------------------------------------------- fixture B(固定桶宽)
# 同 A 的 6 根、但 C 收窄成 10.00..10.15,且 bucket=0.1:行 98..106 共 9 行,原点 9.80。
# 各根覆盖行:A 0..3、B 1..5、C 2..3、D 2..6、E 4..8、F 3..5;字母共 4+5+2+5+5+3 = 24。
# 每行字母数:[1,2,4,5,4,4,2,1,1]。POC:行 3 唯一最多(5),字母 A B C D F,中点 10.15。
# VA:target = ceil(0.7×24) = 17;自 3 扩:4(并列 4 vs 4 → 先上侧)、5(并列先上侧)、2(4 > 2)→ 行 [2..5] 共 17 ≥ 17;
#     val = 9.80+2×0.1 = 10.00,vah = 9.80+6×0.1 = 10.40,coverage = 17/24。
# IB(30)全 6 根(高 10.60 / 低 9.80)。HVN:均值 24/9 ≈ 2.667,×1.5 = 4.0 → 字母数 ≥ 4 的行 2,3,4,5。
#     LVN:≤ 2.667×0.5 = 1.33 → 字母数 1 的行 0,7,8。无零行 → 缺口 []。
B_BARS = [
    _bar("09:35", 9.80, 10.10),
    _bar("09:40", 9.95, 10.30),
    _bar("09:45", 10.00, 10.15),
    _bar("09:50", 10.05, 10.45),
    _bar("09:55", 10.20, 10.60),
    _bar("10:00", 10.10, 10.35),
]


def test_fixture_b_fixed_bucket():
    out = tpo.tpo_profile(B_BARS, "元", bucket=0.1)
    assert_contract(out)
    d = out["details"]
    assert d["bucket"] == pytest.approx(0.1) and d["bucket_mode"] == "fixed"
    assert len(d["rows"]) == 9
    assert d["row_counts"] == [1, 2, 4, 5, 4, 4, 2, 1, 1]
    assert d["total_letters"] == 24
    assert d["poc"]["idx"] == 3 and d["poc"]["count"] == 5
    assert d["poc"]["mid"] == pytest.approx(10.15)
    assert d["poc"]["letters"] == ["A", "B", "C", "D", "F"]
    va = d["value_area"]
    assert (va["lo_idx"], va["hi_idx"]) == (2, 5)
    assert va["val"] == pytest.approx(10.00) and va["vah"] == pytest.approx(10.40)
    assert va["letters"] == 17 and va["target"] == 17
    assert va["coverage"] == pytest.approx(17 / 24)
    assert d["hvn_rows"] == [2, 3, 4, 5]
    assert d["lvn_rows"] == [0, 7, 8]
    assert d["gaps"] == []


# ---------------------------------------------------------------- fixture C(缺口)
# 4 根:日低 9.90 / 日高 10.50 → 振幅 0.60,0.60/26 ≈ 0.0231 → 桶宽 0.025,原点 9.90,共 25 行。
# A 09:35 9.90..10.00 → 行 0..4;B 09:40 10.30..10.40 → 行 16..20;C 09:45 10.35..10.50 → 行 18..24;D 09:50 10.30..10.45 → 行 16..22。
# 行 5..15 共 11 行零字母 → 缺口 [{5,15}]。字母共 5+5+7+7 = 24。
# POC:行 18,19,20 并列 3;日中点 10.20;行 18 中点 10.3625 最近 → POC 行 18。
# VA:target = ceil(0.7×24) = 17;自 18 扩:19、20、21(并列先上)、22(并列先上)、17、16 → 行 [16..22] 共 17 ≥ 17;
#     val = 9.90+16×0.025 = 10.30,vah = 9.90+23×0.025 = 10.475。
C_BARS = [
    _bar("09:35", 9.90, 10.00),
    _bar("09:40", 10.30, 10.40),
    _bar("09:45", 10.35, 10.50),
    _bar("09:50", 10.30, 10.45),
]


def test_fixture_c_gap_and_expansion():
    out = tpo.tpo_profile(C_BARS, "点")
    assert_contract(out)
    d = out["details"]
    assert d["bucket"] == pytest.approx(0.025) and d["base"] == pytest.approx(9.90)
    assert len(d["rows"]) == 25
    assert d["total_letters"] == 24
    assert d["gaps"] == [{"from_idx": 5, "to_idx": 15}]
    assert d["poc"]["idx"] == 18 and d["poc"]["count"] == 3
    va = d["value_area"]
    assert (va["lo_idx"], va["hi_idx"]) == (16, 22)
    assert va["val"] == pytest.approx(10.30) and va["vah"] == pytest.approx(10.475)
    assert va["letters"] == 17 and va["coverage"] == pytest.approx(17 / 24)
    mean = 24 / 25
    assert d["hvn_rows"] == [16, 17, 18, 19, 20, 21, 22]
    assert d["lvn_rows"] == []
    assert out["unit"] == "点"


# ---------------------------------------------------------------- 边界与输入域

def test_flat_day_single_row():
    bars = [_bar("09:35", 10.0, 10.0), _bar("09:40", 10.0, 10.0)]
    out = tpo.tpo_profile(bars, "元")
    assert_contract(out)
    assert out["status"] == "ok"
    d = out["details"]
    assert len(d["rows"]) == 1 and d["row_counts"] == [2]
    assert d["poc"]["idx"] == 0 and d["value_area"]["lo_idx"] == 0 and d["value_area"]["hi_idx"] == 0
    assert d["hvn_rows"] == [] and d["lvn_rows"] == [] and d["gaps"] == []
    assert out["value"] == pytest.approx(d["rows"][0]["mid"])


def test_single_bar_not_meaningful():
    out = tpo.tpo_profile([_bar("09:35", 9.9, 10.1)], "元")
    assert_contract(out)
    assert out["status"] == "not_meaningful" and out["value"] is None and "1 根" in out["reason"]


def test_datetime_prefix_sorted_and_single_day():
    bars = [_bar("2026-12-11 10:00", 10.10, 10.35), _bar("2026-12-11 09:35", 9.80, 10.10)]
    out = tpo.tpo_profile(bars, "元")
    assert out["status"] == "ok"
    assert [c["time"] for c in out["details"]["columns"]] == ["09:35", "10:00"]
    # 跨日 → error
    mixed = [_bar("2026-12-11 09:35", 9.9, 10.0), _bar("2026-12-12 09:35", 9.9, 10.0)]
    assert tpo.tpo_profile(mixed, "元")["status"] == "error"


def test_error_domains():
    bad = [
        [],                                                        # 空
        [_bar("9:35", 9.9, 10.0), _bar("09:40", 9.9, 10.0)],       # 时间格式
        [_bar("09:35", 9.9, 10.0), _bar("09:35", 9.9, 10.0)],      # 重复时间
        [_bar("09:35", 10.0, 9.9), _bar("09:40", 9.9, 10.0)],      # high < low
        [_bar("09:35", 0.0, 10.0), _bar("09:40", 9.9, 10.0)],      # 非正价
        [_bar("09:35", 9.9, 10.0), _bar("09:40", 9.9, 10.0), {"time": "09:45", "low": 9.9}],  # 缺 high
    ]
    for bars in bad:
        out = tpo.tpo_profile(bars, "元")
        assert_contract(out)
        assert out["status"] == "error", out
    assert tpo.tpo_profile(A_BARS, "")["status"] == "error"        # 单位空
    assert tpo.tpo_profile(A_BARS, "元", va_pct=0)["status"] == "error"
    assert tpo.tpo_profile(A_BARS, "元", va_pct=1.5)["status"] == "error"
    assert tpo.tpo_profile(A_BARS, "元", max_rows=1)["status"] == "error"
    assert tpo.tpo_profile(A_BARS, "元", ib_minutes=0)["status"] == "error"
    assert tpo.tpo_profile(A_BARS, "元", bucket=0)["status"] == "error"
    assert tpo.tpo_profile(A_BARS, "元", hvn_factor=-1)["status"] == "error"
    assert tpo.tpo_profile(A_BARS, "元", lvn_factor=0)["status"] == "error"
    # 超过字母上限
    many = [_bar(f"{m // 60:02d}:{m % 60:02d}", 9.9, 10.0) for m in range(729)]
    assert tpo.tpo_profile(many, "元")["status"] == "error"
    # 手动桶太细 → 行数超限
    tiny = [_bar("09:35", 9.90, 10.00), _bar("09:40", 10.30, 10.40)]
    assert tpo.tpo_profile(tiny, "元", bucket=0.0001)["status"] == "error"


def test_max_rows_shapes_auto_bucket():
    # max_rows 只影响自动桶宽:调小 → 桶变粗、行数不超目标太多;nice 档位决定最终行数
    out = tpo.tpo_profile(A_BARS, "元", max_rows=8)
    d = out["details"]
    assert d["bucket"] == pytest.approx(0.1)   # 0.80/8 = 0.1 → 恰在整档上
    assert len(d["rows"]) == 9


# ---------------------------------------------------------------- CLI

def _cli(*args):
    p = subprocess.run([sys.executable, CLI, *args], capture_output=True, text=True, encoding="utf-8")
    return p.returncode, json.loads(p.stdout)


def test_cli_tpo_profile():
    rc, out = _cli("tpo_profile", "--args", json.dumps({"bars": A_BARS, "unit": "元"}), "--evidence", "ev-abc001")
    assert rc == 0, out
    assert out["output"]["status"] == "ok"
    assert out["calculation_id"].startswith("calc-")
    assert out["output"]["display"] and out["output"]["display"].endswith("元")
    assert out["output"]["details"]["poc"]["idx"] == 8
    # 同参同身份;改一根 → 身份变
    rc2, out2 = _cli("tpo_profile", "--args", json.dumps({"bars": A_BARS, "unit": "元"}), "--evidence", "ev-abc001")
    assert out2["calculation_id"] == out["calculation_id"]
    rc3, out3 = _cli("tpo_profile", "--args", json.dumps({"bars": A_BARS[:5], "unit": "元"}), "--evidence", "ev-abc001")
    assert out3["calculation_id"] != out["calculation_id"]
    # not_meaningful → 退出码 2;error → 3
    rc4, out4 = _cli("tpo_profile", "--args", json.dumps({"bars": [_bar("09:35", 9.9, 10.1)], "unit": "元"}))
    assert rc4 == 2 and out4["output"]["status"] == "not_meaningful"
    rc5, out5 = _cli("tpo_profile", "--args", json.dumps({"bars": [], "unit": "元"}))
    assert rc5 == 3 and out5["output"]["status"] == "error"

def _day_rows(closes):
    from datetime import date, timedelta

    d0 = date(2026, 1, 5)
    return [
        {"date": (d0 + timedelta(days=i)).isoformat(), "open": c, "high": c + 1.0,
         "low": max(c - 1.0, 0.01), "close": c}
        for i, c in enumerate(closes)
    ]


def test_conditional_up_rate_three_up_hit_rate():
    closes = [float(5 + i) for i in range(15)]  # 严格上行
    bars = _day_rows(closes)
    out = tpo.conditional_up_rate(bars, min_samples=10)
    assert out["status"] == "ok"
    conds = {c["key"]: c for c in out["details"]["conditions"]}
    three = conds["three_up"]
    assert three["state"] is True
    assert three["samples"] == 11  # t=3..13(t=14 没有次日)
    assert three["up_rate"] == 1.0
    assert three["up_count"] == 11
    assert conds["above_ma20"]["state"] is False and conds["above_ma20"]["samples"] == 0
    assert conds["above_ma20"]["up_rate"] is None
    assert conds["upper_third"]["state"] is False  # 收盘在区间正中
    out2 = tpo.conditional_up_rate(bars, min_samples=12)
    conds2 = {c["key"]: c for c in out2["details"]["conditions"]}
    assert conds2["three_up"]["up_rate"] is None and conds2["three_up"]["samples"] == 11


def test_conditional_up_rate_sorts_and_rejects():
    bars = _day_rows([float(5 + i) for i in range(15)])
    a = tpo.conditional_up_rate(bars, min_samples=10)
    b = tpo.conditional_up_rate(list(reversed(bars)), min_samples=10)
    assert a["details"]["conditions"] == b["details"]["conditions"]
    assert tpo.conditional_up_rate(bars + [dict(bars[-1])])["status"] == "error"
    bad = _day_rows([5.0] * 6)
    bad[0]["close"] = 0
    assert tpo.conditional_up_rate(bad)["status"] == "error"
    assert tpo.conditional_up_rate(_day_rows([5.0, 6.0, 7.0, 8.0]))["status"] == "not_meaningful"


def test_tpo_multi_period_day():
    bars = [
        {"time": "2026-01-05", "high": 10.5, "low": 9.5},
        {"time": "2026-01-06", "high": 11.0, "low": 10.0},
        {"time": "2026-01-07", "high": 10.8, "low": 9.8},
        {"time": "2026-01-08", "high": 11.2, "low": 10.2},
    ]
    out = tpo.tpo_profile(bars, "元", period="day")
    assert out["status"] == "ok"
    det = out["details"]
    assert det["params"]["period"] == "day"
    assert det["ib"]["basis"] == "first_bar"
    assert det["ib"]["high"] == 10.5 and det["ib"]["low"] == 9.5
    assert det["columns"][0]["time"] == "2026-01-05"
    assert det["columns"][3]["letter"] == "D"
    assert tpo.tpo_profile(bars, "元")["status"] == "error"  # intraday 档跨日
    assert tpo.tpo_profile(bars, "元", period="quarter")["status"] == "error"
    out2 = tpo.tpo_profile(list(reversed(bars)), "元", period="week")
    assert out2["status"] == "ok" and out2["details"]["columns"][0]["time"] == "2026-01-05"

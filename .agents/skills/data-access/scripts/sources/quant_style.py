"""风格池窗口收益与超额(量化研究 · 风格检测的计算型端点 quant_style_snapshot)。

腾讯指数日 K(默认前复权,最近 KLINE_COUNT 根)→ calc.style.style_returns 对齐算术:
- 池与窗口预注册在模块常量(BENCHMARK_CODE / STYLE_POOL / WINDOWS):改参数 = 新版本号,旧快照不回写;
  基准 = 沪深300(sh000300),风格 = 中证500(sh000905)/ 中证1000(sh000852)/ 国证2000(sz399303);
- 基准日 K 取不到、或不足 2 天 → DataNotAvailable(没有基准算不出超额、窗口收益不成形,原因给到天数);单个风格取不到不致命:
  该行 available=False + 原因,其余行照出;
- settled 口径:基准末根 K 线日期 < 今天(北京)= 定稿;末根就是今天 = 盘中,数字还会变;
- 日期对齐后公共交易日不够窗口的 → 该窗口 null + 说明,不硬算、不拿 0 冒充(calc.style 口径);
- 🔴 指数日 K 只有价格:没有成交额 / 换手率维度,是缺口不是 0;窗口收益是历史事实,不是信号、不荐股。"""
from __future__ import annotations

import os
import sys
from typing import Any, Optional, Tuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "..", ".."))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)
from calc import style as STYLE  # noqa: E402
from calc.formulas import CALC_VERSION  # noqa: E402
from sources import astock_ported as P  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources._http import DataNotAvailable  # noqa: E402

# ---- 预注册参数(改这里 = 新版本号,旧快照不回写)----
BENCHMARK_CODE = "sh000300"     # 基准:沪深300(腾讯码带交易所前缀)
BENCHMARK_NAME = "沪深300"
STYLE_POOL: Tuple[Tuple[str, str], ...] = (   # 风格池:大 / 中 / 小盘代理
    ("sh000905", "中证500"),
    ("sh000852", "中证1000"),
    ("sz399303", "国证2000"),
)
WINDOWS: Tuple[int, ...] = (20, 60, 120)   # 窗口(交易日)
KLINE_COUNT = 320   # 120 日窗口要 121+ 个对齐交易日,留对齐余量(与拥挤视图同口径)


def _rows_of(code: str, name: str) -> Tuple[list, Optional[str], Optional[str]]:
    """取一个指数的日 K → (rows, source_url, 失败原因)。rows = [{code, date, close}],失败时 rows 为空。"""
    try:
        frame = P.tencent_kline(code, period="day", count=KLINE_COUNT)
    except Exception as exc:  # noqa: BLE001
        return [], None, str(exc)[:120] or "原因没给"
    if frame is None or frame.empty:
        return [], None, f"{name}({code})没有日 K 线"
    rows = [{"code": code, "date": str(r["date"]), "close": float(r["close"])}
            for r in frame.to_dict("records")]
    return rows, str(frame["source_url"].iloc[0]), None


def build_style_snapshot() -> dict:
    """风格池窗口收益与超额:基准沪深300 × 风格池各指数,20 / 60 / 120 交易日窗口(腾讯指数日 K)。"""
    bench_rows, bench_url, bench_err = _rows_of(BENCHMARK_CODE, BENCHMARK_NAME)
    if bench_err or not bench_rows:
        raise DataNotAvailable(f"基准({BENCHMARK_NAME})日 K 没取到:{bench_err or '空 K 线'} —— 没有基准算不出超额")
    rows: list = list(bench_rows)
    failed: dict = {}
    for code, name in STYLE_POOL:
        pool_rows, _url, err = _rows_of(code, name)
        if err or not pool_rows:
            failed[code] = err or "空 K 线"
        else:
            rows.extend(pool_rows)
    out = STYLE.style_returns(rows, BENCHMARK_CODE, WINDOWS)
    if out["status"] == "error":
        raise DataNotAvailable(f"calc.style.style_returns 拒绝输入:{out['reason']}")
    if out["status"] == "not_meaningful":
        # 基准日 K 取到了但不足 2 天:rows 全空 —— 具体原因(基准是谁、只有几天)直接给出去,
        # 不退化成映射层的通用「一条证据都没出」。
        raise DataNotAvailable(out["reason"])
    by_code = {r["code"]: r for r in out["details"]["rows"]}
    pool: list = []
    for code, name in STYLE_POOL:
        if code in failed:
            pool.append({"code": code, "name": name, "available": False, "reason": failed[code], "as_of": None,
                         "windows": [{"window": w, "ret_pct": None, "spread_pp": None, "note": failed[code]}
                                     for w in WINDOWS]})
        elif code in by_code:
            r = by_code[code]
            pool.append({"code": code, "name": name, "available": r["available"], "reason": r["reason"],
                         "as_of": r["as_of"], "windows": r["windows"]})
    last_date = out["details"]["date"]
    return {"date": last_date, "settled": bool(last_date) and last_date < S.today_sh(),
            "windows": list(WINDOWS), "benchmark": {"code": BENCHMARK_CODE, "name": BENCHMARK_NAME},
            "common_days": out["details"]["common_days"], "pool": pool,
            "source_url": bench_url, "calc_version": CALC_VERSION}
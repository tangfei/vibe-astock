"""风格池窗口收益与超额(风格检测):确定性纯函数。

输入一叠日线行 rows = [{code, date, close}](乱序自动按 code 分组、组内按日期升序;重复 (code, date) → error;
收盘价须为正有限数),benchmark 是基准代码(必须在输入里),windows 是窗口(交易日)列表(1..1000 的整数)。
输出每个非基准代码一行:窗口收益 %(公共日末根收盘 ÷ 往前 w 个公共日收盘 − 1)× 100 与超额(个百分点)。
日期对齐取各代码与基准交易日的交集,窗口两端都按各自的公共日取数(两条序列落在同一些公共日上);
公共日不够的窗口 → null + 说明,不硬算、不造数;超额 = 风格窗口收益 − 基准同窗口收益;收益 / 超额四舍五入到 4 位。
池(基准 / 风格代码与名称)与窗口由调用方(取数层端点)预注册,本函数只做对齐与算术;行按 code 排、基准不出行。
风格窗口收益是历史事实,不是信号、不荐股;口径细节见 SPEC.md §2f。"""
from __future__ import annotations

import re
from datetime import date
from typing import Any, Dict, List, Tuple

from calc.formulas import CalcInputError, _err, _num, _res

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_MAX_WINDOW = 1000           # 窗口上限(交易日):风格池读数超过 1000 日属荒谬输入,拒绝
_MIN_COMMON_DAYS = 2         # 算得出最小窗口(w=1)所需的最少公共交易日


def _validate(rows: Any, benchmark: Any, windows: Any) -> Tuple[Dict[str, Dict[str, float]], str, List[int]]:
    """逐行校验并分组:{code: {date: close}};错误一律 CalcInputError(消息含出错字段名)。"""
    if not isinstance(rows, (list, tuple)) or not rows:
        raise CalcInputError("rows 必须是非空的日 K 线行列表")
    if not isinstance(benchmark, str) or not benchmark.strip():
        raise CalcInputError(f"benchmark 须为非空字符串:{benchmark!r}")
    bench = benchmark.strip()
    if not isinstance(windows, (list, tuple)) or not windows:
        raise CalcInputError(f"windows 须为非空的窗口列表:{windows!r}")
    wins: List[int] = []
    for w in windows:
        if isinstance(w, bool) or not isinstance(w, int) or not (1 <= w <= _MAX_WINDOW):
            raise CalcInputError(f"windows 须为 1..{_MAX_WINDOW} 的整数:{w!r}")
        wins.append(w)
    series: Dict[str, Dict[str, float]] = {}
    seen = set()
    for i, r in enumerate(rows):
        if not isinstance(r, dict):
            raise CalcInputError(f"rows[{i}] 不是对象")
        code = r.get("code")
        if not isinstance(code, str) or not code.strip():
            raise CalcInputError(f"rows[{i}].code 缺失或不是非空字符串:{code!r}")
        code = code.strip()
        d = r.get("date")
        if not (isinstance(d, str) and _DATE_RE.match(d.strip())):
            raise CalcInputError(f"rows[{i}].date 格式非法:{d!r}(须 YYYY-MM-DD)")
        d = d.strip()
        try:
            date.fromisoformat(d)
        except ValueError:
            raise CalcInputError(f"rows[{i}].date 不是合法日历日:{d!r}") from None
        c = _num(r.get("close"), f"rows[{i}].close")
        if c <= 0:
            raise CalcInputError(f"rows[{i}]({code} {d})收盘价须为正:{c}")
        if (code, d) in seen:
            raise CalcInputError(f"rows 有重复的 (code, date):{code} {d}")
        seen.add((code, d))
        series.setdefault(code, {})[d] = c
    if bench not in series:
        raise CalcInputError(f"benchmark({bench})不在输入 rows 的代码里")
    return series, bench, wins


def style_returns(rows: Any, benchmark: str, windows: Any = (20, 60, 120)) -> dict:
    """风格池窗口收益与超额:基准 + 各风格代码按公共交易日对齐,逐窗口给收益 % 与超额(个百分点)。

    rows:[{code, date, close}] 日线行(乱序自动对齐;重复 (code, date) / 非法日期 / 非正收盘价 → error);
    benchmark:基准代码,必须在 rows 里;windows:窗口(交易日)列表,默认 (20, 60, 120)。
    基准日 K 不足 2 天 → not_meaningful;某代码与基准公共日不足 → 该行 available=false + 原因,
    单个窗口公共日不够 → 该窗口 null + 说明,都不拿 0 或别的窗口冒充。"""
    try:
        series, bench, wins = _validate(rows, benchmark, windows)
    except CalcInputError as ex:
        return _err(str(ex))
    bench_dates = sorted(series[bench])
    common_days = len(bench_dates)
    details: Dict[str, Any] = {"benchmark": bench, "windows": wins,
                               "date": bench_dates[-1], "common_days": common_days, "rows": []}
    if common_days < _MIN_COMMON_DAYS:
        return _res("not_meaningful", None, "",
                    reason=f"基准({bench})日 K 只有 {common_days} 天,窗口收益不成形", **details)
    for code in sorted(k for k in series if k != bench):
        own = series[code]
        common = [d for d in sorted(own) if d in series[bench]]
        enough = len(common) >= _MIN_COMMON_DAYS
        row: Dict[str, Any] = {"code": code, "available": enough,
                               "reason": None if enough else
                               ("与基准没有公共交易日" if not common else
                                f"与基准的公共交易日只有 {len(common)} 个(至少 {_MIN_COMMON_DAYS} 个才算得出窗口)"),
                               "as_of": common[-1] if common else None, "windows": []}
        for w in wins:
            entry: Dict[str, Any] = {"window": w, "ret_pct": None, "spread_pp": None, "note": None}
            if not enough:
                entry["note"] = row["reason"]
            elif len(common) - 1 < w:
                entry["note"] = f"日期对齐后公共交易日只有 {len(common)} 个(窗口 {w} 需要 {w + 1} 个)"
            else:
                last, prev = common[-1], common[-1 - w]
                r_own = own[last] / own[prev] - 1
                r_bench = series[bench][last] / series[bench][prev] - 1   # 基准也在同一批公共日上取数
                entry["ret_pct"] = round(r_own * 100, 4)
                entry["spread_pp"] = round((r_own - r_bench) * 100, 4)
            row["windows"].append(entry)
        details["rows"].append(row)
    return _res("ok", None, "", **details)
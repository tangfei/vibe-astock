"""四度空间(TPO / Time Price Opportunity,Market Profile):确定性纯函数。

输入某交易日的分钟 / 5 分钟 K 线(同一交易日、按时间可排序),输出:
- TPO 网格:行 = 等宽价格桶,列 = 时间桶(每根 K 线一列),每根 K 线覆盖的价格行放上该列字母(A..Z、a..z、AA..ZZ);
- POC:字母最多的行(并列取离当日中点最近、再并列取低行),value = POC 行中点;
- 价值区域:自 POC 行逐行向字母多的一侧扩(并列先上侧、即价格更高的一侧)直到含 ≥ va_pct 的字母,val / vah 为区域下 / 上边界;
- IB:首根时间起 ib_minutes 分钟内的各根高低;
- HVN / LVN:行字母数 ≥ 均值 × hvn_factor / (0, 均值 × lvn_factor];
- 缺口:网格内 0 字母的连续行段(当日最低 / 最高价所在行必有字母,缺口只可能出现在中间)。
桶宽(nice_bucket_width)与字母顺序(column_letter)是纯函数,测试钉住。只给已发生的盘面分布事实,不做任何解读、方向或信号。
口径细节见 SPEC.md §2d。"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple

from calc.formulas import CalcInputError, _err, _num, _res

MAX_ROWS_LIMIT = 400   # 网格行数硬上限:桶太细(手动 bucket 过小)时拒绝,不给 absurd 大的网格
MAX_COLUMNS = 728      # 字母上限:A..Z(26)+ a..z(26)+ AA..ZZ(676)= 728 列;A 股一天 m1 也只有 240 根
_NICE_MANTISSAS = (1.0, 2.0, 2.5, 5.0)
_TIME_RE = re.compile(r"^(?:(\d{4}-\d{2}-\d{2})[ T])?([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$")
_ROW_EPS = 1e-9        # 桶归行的商空间 epsilon:吸收浮点除 / 减噪声(商 ≤ 4.5e6 内噪声 < 1e-9);同一价格永远落同一行


def nice_bucket_width(x: float) -> float:
    """≥ x 的最小「整」桶宽:x ∈ {1, 2, 2.5, 5} × 10^k。相对容差 1e-9 吸收浮点噪声(整除边界不被噪声推过一档)。"""
    v = _num(x, "nice_bucket_width 的 x")
    if v <= 0:
        raise CalcInputError(f"nice_bucket_width 的 x 须为正:{x!r}")
    exp = math.floor(math.log10(v))
    for k in range(exp, exp + 3):
        for m in _NICE_MANTISSAS:
            cand = m * 10.0 ** k
            if cand >= v * (1 - 1e-9):
                return cand
    return 10.0 ** (exp + 1)   # 理论上到不了:10^(exp+1) 必然 ≥ x;留着兜底


def column_letter(i: int) -> str:
    """第 i 个时间列的字母:0..25 → A..Z;26..51 → a..z;52..727 → AA..ZZ。顺序即字母表序,测试钉住。"""
    if isinstance(i, bool) or not isinstance(i, int) or not (0 <= i < MAX_COLUMNS):
        raise CalcInputError(f"column_letter 的序号须在 0..{MAX_COLUMNS - 1} 的整数:{i!r}")
    if i < 26:
        return chr(65 + i)
    if i < 52:
        return chr(97 + i - 26)
    j = i - 52
    return chr(65 + j // 26) + chr(65 + j % 26)


def _row_of(price: float, width: float) -> int:
    """价格落在第几号价格桶(自 0 起的绝对行号):floor(price / width + ε)。"""
    return math.floor(price / width + _ROW_EPS)


def _bars(bars: Any, name: str = "bars") -> List[Tuple[str, str, float, float]]:
    """分钟 K 线校验并排序,返回 [(日期或 "", "HH:MM", low, high)]。

    time 收 "HH:MM" 或 "YYYY-MM-DD HH:MM"(秒可有可无、忽略);给日期的必须同一天;重复时间 → error。"""
    if not isinstance(bars, (list, tuple)) or not bars:
        raise CalcInputError(f"{name} 必须是非空的分钟 K 线列表")
    if len(bars) > MAX_COLUMNS:
        raise CalcInputError(f"{name} 有 {len(bars)} 根,超过字母上限 {MAX_COLUMNS} 列")
    out: List[Tuple[str, str, float, float]] = []
    days = set()
    for i, b in enumerate(bars):
        if not isinstance(b, dict):
            raise CalcInputError(f"{name}[{i}] 不是对象")
        t = b.get("time")
        m = _TIME_RE.match(t.strip()) if isinstance(t, str) else None
        if not m:
            raise CalcInputError(f"{name}[{i}] 时间格式非法:{t!r}(须 HH:MM 或 YYYY-MM-DD HH:MM)")
        day = m.group(1) or ""
        hm = f"{m.group(2)}:{m.group(3)}"
        lo = _num(b.get("low"), f"{name}[{i}].low")
        hi = _num(b.get("high"), f"{name}[{i}].high")
        if lo <= 0 or hi <= 0:
            raise CalcInputError(f"{name}[{i}]({hm})价格须为正:low={lo} high={hi}")
        if hi < lo:
            raise CalcInputError(f"{name}[{i}]({hm})high < low")
        if day:
            days.add(day)
        out.append((day, hm, lo, hi))
    if len(days) > 1:
        raise CalcInputError(f"{name} 跨了多个交易日:{sorted(days)};四度空间一次只算一个交易日")
    out.sort(key=lambda r: (r[0], r[1]))
    for a, b in zip(out, out[1:]):
        if a[:2] == b[:2]:
            raise CalcInputError(f"{name} 有重复时间 {a[1]}")
    return out


def _minutes(hm: str) -> int:
    return int(hm[:2]) * 60 + int(hm[3:])


def tpo_profile(bars, unit: str, bucket: Optional[float] = None, max_rows: int = 26,
                va_pct: float = 0.7, ib_minutes: int = 30, hvn_factor: float = 1.5, lvn_factor: float = 0.5) -> dict:
    """一个交易日的 TPO 网格与 POC / 价值区域 / IB / HVN / LVN / 缺口。

    bars:[{time, high, low}] 同一交易日的分钟序列(见 _bars);unit:价格单位(点 / 元,原样带出,不换算);
    bucket:None → 自动(nice_bucket_width(当日振幅 / max_rows));否则用给定的正桶宽。
    max_rows:自动桶宽时的行数目标(2..400);va_pct:价值区域字母覆盖率 (0, 1];ib_minutes:IB 窗口(1..480 分钟,自首根时间起);
    hvn_factor / lvn_factor:行字母密度阈值倍数(均 > 0)。
    value = POC 行中点;details 带完整网格(每行 idx / low / high / mid / count / letters)与全部读数。"""
    try:
        bs = _bars(bars)
        if not isinstance(unit, str) or not unit.strip():
            raise CalcInputError(f"unit 须为非空字符串(点 / 元):{unit!r}")
        unit = unit.strip()
        if isinstance(max_rows, bool) or not isinstance(max_rows, int) or not (2 <= max_rows <= MAX_ROWS_LIMIT):
            raise CalcInputError(f"max_rows 须为 2..{MAX_ROWS_LIMIT} 的整数:{max_rows!r}")
        va = _num(va_pct, "va_pct")
        if not (0 < va <= 1):
            raise CalcInputError(f"va_pct 须在 (0, 1]:{va}")
        if isinstance(ib_minutes, bool) or not isinstance(ib_minutes, int) or not (1 <= ib_minutes <= 480):
            raise CalcInputError(f"ib_minutes 须为 1..480 的整数:{ib_minutes!r}")
        hvn_f = _num(hvn_factor, "hvn_factor")
        lvn_f = _num(lvn_factor, "lvn_factor")
        if hvn_f <= 0 or lvn_f <= 0:
            raise CalcInputError(f"hvn_factor / lvn_factor 须为正:{hvn_factor!r} / {lvn_factor!r}")
        w: Optional[float] = None
        if bucket is not None:
            w = _num(bucket, "bucket")
            if w <= 0:
                raise CalcInputError(f"bucket 须为正:{bucket!r}")
    except CalcInputError as ex:
        return _err(str(ex))
    n = len(bs)
    if n < 2:
        return _res("not_meaningful", None, unit, reason=f"只有 {n} 根分钟 K 线,时间价格分布不成形", bars=n)
    day_low = min(r[2] for r in bs)
    day_high = max(r[3] for r in bs)
    if w is None:
        span = day_high - day_low
        w = nice_bucket_width(span / max_rows if span > 0 else max(abs(day_high), 1.0) * 0.01)
    r_lo = _row_of(day_low, w)
    n_rows = _row_of(day_high, w) - r_lo + 1
    if n_rows > MAX_ROWS_LIMIT:
        return _err(f"价格桶过细:行数 {n_rows} > {MAX_ROWS_LIMIT},请加大 bucket 或用自动桶宽")
    base = r_lo * w   # 网格原点(第 0 行下边界);当日最低价必落第 0 行
    grid: List[List[str]] = [[] for _ in range(n_rows)]
    for j, (_, _, lo, hi) in enumerate(bs):
        letter = column_letter(j)
        for k in range(_row_of(lo, w) - r_lo, _row_of(hi, w) - r_lo + 1):
            grid[k].append(letter)
    counts = [len(g) for g in grid]
    total = sum(counts)
    day_mid = (day_low + day_high) / 2

    # POC:字母最多的行;并列取离当日中点最近,再并列取低行
    best = max(counts)
    poc_k = min((k for k in range(n_rows) if counts[k] == best),
                key=lambda k: (abs(base + (k + 0.5) * w - day_mid), k))
    # 价值区域:自 POC 逐行扩,每步取上 / 下相邻行中字母多的一侧(并列先上侧);到网格边界为止
    target = math.ceil(va * total - 1e-9)
    lo_k = hi_k = poc_k
    va_letters = counts[poc_k]
    while va_letters < target:
        up = counts[hi_k + 1] if hi_k + 1 < n_rows else -1
        dn = counts[lo_k - 1] if lo_k - 1 >= 0 else -1
        if up < 0 and dn < 0:
            break
        if up >= dn:
            hi_k += 1
            va_letters += counts[hi_k]
        else:
            lo_k -= 1
            va_letters += counts[lo_k]
    # IB:自首根时间起 ib_minutes 分钟内的各根
    cutoff = _minutes(bs[0][1]) + ib_minutes
    ib_rows = [r for r in bs if _minutes(r[1]) <= cutoff]
    # HVN / LVN / 缺口
    mean = total / n_rows
    hvn = [k for k in range(n_rows) if counts[k] >= mean * hvn_f]
    lvn = [k for k in range(n_rows) if 0 < counts[k] <= mean * lvn_f]
    gaps: List[Dict[str, int]] = []
    k = 0
    while k < n_rows:
        if counts[k] == 0:
            j = k
            while j + 1 < n_rows and counts[j + 1] == 0:
                j += 1
            gaps.append({"from_idx": k, "to_idx": j})
            k = j + 1
        else:
            k += 1

    row_list = [{"idx": k, "low": base + k * w, "high": base + (k + 1) * w,
                 "mid": base + (k + 0.5) * w, "count": counts[k], "letters": grid[k]}
                for k in range(n_rows)]
    poc_mid = base + (poc_k + 0.5) * w
    poc = {"idx": poc_k, "low": base + poc_k * w, "high": base + (poc_k + 1) * w,
           "mid": poc_mid, "count": counts[poc_k], "letters": grid[poc_k]}
    det: Dict[str, Any] = {
        "bars": n,
        "day": {"low": day_low, "high": day_high, "mid": day_mid,
                "first_time": bs[0][1], "last_time": bs[-1][1]},
        "bucket": w, "bucket_mode": "fixed" if bucket is not None else "auto", "base": base,
        "rows": row_list,
        "columns": [{"index": j, "letter": column_letter(j), "time": r[1]} for j, r in enumerate(bs)],
        "row_counts": counts,
        "total_letters": total,
        "poc": poc,
        "value_area": {"lo_idx": lo_k, "hi_idx": hi_k, "val": base + lo_k * w, "vah": base + (hi_k + 1) * w,
                       "letters": va_letters, "coverage": va_letters / total, "target": target},
        "ib": {"minutes": ib_minutes, "first_time": bs[0][1], "bars": len(ib_rows),
               "high": max(r[3] for r in ib_rows), "low": min(r[2] for r in ib_rows)},
        "hvn_rows": hvn, "lvn_rows": lvn, "gaps": gaps,
        "params": {"max_rows": max_rows, "va_pct": va, "ib_minutes": ib_minutes,
                   "hvn_factor": hvn_f, "lvn_factor": lvn_f},
    }
    return _res("ok", poc_mid, unit, **det)
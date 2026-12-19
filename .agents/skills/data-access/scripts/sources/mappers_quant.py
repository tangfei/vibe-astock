"""映射层：量化研究计算型端点（quant_market_crowding / quant_style_snapshot）。约定同 mappers.py / mappers_shortline.py。

- 比例按 **%** 入证据（与盯盘的成交额榜一致）；每条 note 写清分母 / 口径 / 来源。
- 风格池成分没取到 → 标 partial、原因写进 degraded；集中度读数照出，池失败不致命。
- 风格窗口收益 = 结果行 × 窗口一条证据；单风格取不到 → degraded + partial；一条证据都没有才 failed。
- 🔴 盘后包没有换手率字段：证据里没有高换手占比 —— 这是缺口不是 0，computation note 里写明。
- 🔴 指数日 K 只有价格维度：风格检测的证据里没有成交额 / 换手率口径 —— 同样是缺口不是 0。
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources.mappers import empty  # noqa: E402
from sources.mappers_shortline import _Acc  # noqa: E402
from sources.quant_crowding import LEADERSHIP_DECILE, P_SHARES, STYLE_POOL_CODE  # noqa: E402
from sources.quant_style import KLINE_COUNT  # noqa: E402


def _computation(fn: str, params: dict, note: str) -> dict:
    """计算型端点的 computation 块,形状同 mappers_shortline._computation;
    不带「移植自 Vibe AStock v2.0.0」前缀 —— 这个端点是量化研究新写的,不是移植。"""
    return {"kind": "computed_endpoint", "library": f"sources.{fn}", "params": params,
            "note": f"取数层确定性计算(非 calc DAG)；{note}"}


def quant_market_crowding_map(result: dict, ctx: dict) -> dict:
    """全市场集中度与拥挤：一个读数一条证据，期间是那一天；池失败进 degraded，一条证据都没有才 failed。"""
    if not result:
        return empty("全市场拥挤度计算为空")
    day = result["date"]
    a = _Acc(ctx, day)
    ts: dict = result.get("top_share") or {}
    br: dict = result.get("breadth") or {}
    ls: dict = result.get("leadership_spread") or {}
    pool: dict = result.get("pool") or {}
    traded = result.get("total_traded")
    traded_txt = f"{traded} 只" if traded is not None else "只数没取到"
    base = f"{day} 通达信盘后包，有成交的沪深京 A 股 {traded_txt}；单日单源，成交额口径不混比"
    # 证据字段跟着预注册参数生成:加一个分位 = 加一条证据,computation 的 params 不会说谎
    for p in P_SHARES:
        pct = int(round(p * 100))
        a.num(f"top{pct}_share", ts.get(f"p{pct}"), "%", note=f"成交额前 {pct}%只数（向上取整）的成交额 ÷ 全市场成交额；{base}")
    a.num("hhi", result.get("hhi"), "小数", note=f"Σ（个股成交额 ÷ 全市场成交额）²，无量纲；{base}")
    a.num("effective_n", result.get("effective_n"), "只", note=f"= 1 ÷ HHI，等价于多少只成交额相同的股票；{base}")
    a.num("gini", result.get("gini"), "小数", note=f"按成交额升序的基尼系数（0~1，升序公式）；{base}")
    a.num("up_share", br.get("up_share"), "%", note=f"上涨家数 ÷（涨+跌+平）家数；收盘价或前收没值的行不进分母；{base}")
    a.num("amount_up_share", br.get("amount_up_share"), "%", note=f"上涨股的成交额 ÷ 全市场成交额；{base}")
    a.num("leadership_spread", ls.get("value"), "个百分点", note=f"成交额前十分位（加权涨跌幅）− 其余行（涨跌幅中位数）；{base}")
    a.num("pool_amount_share", pool.get("amount_share"), "%",
          note=f"风格池（{pool.get('index_name') or '国证2000'}）成分里当日有成交的只数，其成交额合计 ÷ 全市场成交额；{base}")
    a.num("total_traded", traded, "只", note=f"盘后包里有成交的沪深京 A 股只数；{base}")
    a.num("total_amount", result.get("total_amount"), "元", note=f"盘后包全市场成交额合计；{base}")
    if not pool.get("available"):
        a.degraded.append(f"风格池（{pool.get('index_name') or '国证2000'}）成分没取到：{pool.get('reason') or '原因没给'}")
    extra = {"date": day, "result": result,
             "computation": _computation("quant_crowding.build_market_crowding",
                                         {"date": day, "p_shares": list(P_SHARES), "decile": LEADERSHIP_DECILE, "pool": STYLE_POOL_CODE},
                                         note=f"通达信盘后包 {result.get('source_url')}；单日单源，成交额口径不混比；包内无换手率字段，高换手占比是缺口")}
    return a.finish(True, extra, "全市场拥挤度一条证据都没出")


def quant_style_snapshot_map(result: dict, ctx: dict) -> dict:
    """风格池窗口收益与超额：结果行 × 窗口一条证据；单风格取不到进 degraded，一条证据都没有才 failed。"""
    if not result:
        return empty("风格池窗口收益计算为空")
    day = result["date"]
    a = _Acc(ctx, day)
    bench: dict = result.get("benchmark") or {}
    base = (f"{day} 腾讯指数日 K；基准 {bench.get('name') or ''}（{bench.get('code') or ''}）；"
            f"两条序列按日期对齐落在同一批公共交易日（共 {result.get('common_days')} 天）上取数")
    for row in result.get("pool") or []:
        code, name = row.get("code"), row.get("name")
        if not row.get("available"):
            a.degraded.append(f"{name}（{code}）窗口收益没算出来：{row.get('reason') or '原因没给'}")
            continue
        for w in row.get("windows") or []:
            win = w.get("window")
            a.num(f"ret_{code}_w{win}", w.get("ret_pct"), "%",
                  note=f"{name} {win} 交易日窗口收益 =（窗口末根收盘 ÷ {win} 个交易日前收盘 − 1）× 100；{base}")
            a.num(f"spread_{code}_w{win}", w.get("spread_pp"), "个百分点",
                  note=f"{name} {win} 交易日超额（百分点）= 本窗口收益 − 基准同窗口收益；{base}")
    extra = {"date": day, "result": result,
             "computation": _computation("quant_style.build_style_snapshot",
                                         {"windows": result.get("windows"),
                                          "pool": [r.get("code") for r in result.get("pool") or []],
                                          "kline_count": KLINE_COUNT},
                                         note=f"腾讯指数日 K {result.get('source_url')}；窗口收益与超额由 calc.style.style_returns 确定性计算（版本 {result.get('calc_version')}）；指数日 K 只有价格维度，成交额 / 换手率口径是缺口")}
    return a.finish(result.get("settled", True), extra, "风格收益一条证据都没出")
"""腾讯财经源:批量实时行情(个股 / 指数 / ETF / 北交所),含僵尸报价判定;另含排行榜接口
(getBoardRankList / pt/getRank)的个股主力净额榜与全市场行业分组 —— 东财 clist 通道的备源。零鉴权。"""
from __future__ import annotations

import contextvars
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources._http import http_get  # noqa: E402

SH_INDEX = {"000300", "000905", "000016", "000688", "000852", "000010"}  # 沪指数白名单(裸码会被当成深市)
_HDR = {"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"}


def tencent_prefix(code: str) -> str:
    """与 a-stock-data get_prefix 一致的前缀路由;显式 sh/sz/bj 前缀透传(解决 000001 歧义)。"""
    c = str(code).strip()
    low = c.lower()
    # 🔴 美股 / 港股代码**原样透传,不转小写**:腾讯对它们大小写敏感 ——
    #    `usDJI` 有数据、`usdji` 返回 `v_usdji="1";`(空壳,20 字节)。
    #    转了小写不会报错,只是那一条**静默地没有了** —— 界面上表现为"少一张卡片"。
    if low.startswith(("us", "hk")):
        return c
    if low.startswith(("sh", "sz", "bj")):
        return low
    if c.startswith("92"):
        return f"bj{c}"
    if c in SH_INDEX or c.startswith(("5", "6", "9")):
        return f"sh{c}"
    if c.startswith(("4", "8")):
        return f"bj{c}"
    return f"sz{c}"


def _f(vals: list, i: int) -> Optional[float]:
    """取不到 / 空 / 非数 → None。🔴 以前读成 0.0:涨跌幅为空就成了一条「涨跌幅 0%」的有效证据(审计 B4)。"""
    try:
        v = float(vals[i]) if vals[i] not in ("", None) else None
    except (ValueError, IndexError, TypeError):
        return None
    return None if v is None or v != v else v


def _opt(vals: list, i: int, zero_is_missing: bool = False) -> Optional[float]:
    """取不到 / 空 / 非数 → None（不当 0）。zero_is_missing：这个字段源用 0 表示没有（如市净率）。"""
    try:
        v = float(vals[i])
    except (ValueError, IndexError, TypeError):
        return None
    return None if v != v or (zero_is_missing and v == 0) else v


# 🔴 港股、美股的字段布局和 A 股不一样（2026-10-09 逐位核对腾讯、阿里、建行、平安、苹果、伯克希尔）：
#    A 股的 46 号位在港美股是英文名，按 A 股读出来市净率永远是 0；港股 38 号位恒为 0，换手率在 59 号位
#    （= 成交量 ÷ 港股股数，建行、平安这类 A+H 公司也对得上）；47–49、52 号位在港美股是每股收益、52 周高低价等，
#    不是涨跌停价、量比、静态市盈率 —— 港美股没有涨跌停，这几样一律不出。
_GLOBAL_LAYOUT = {
    "hk": {"pb": 58, "turnover_pct": 59},
    "us": {"pb": 51, "turnover_pct": 38},
}
_NOT_IN_GLOBAL = ("limit_up", "limit_down", "vol_ratio", "pe_static", "amplitude_pct")


def tencent_quotes(codes) -> dict:
    """批量行情:{入参写法: {name, price, last_close, open, change_pct, high, low, amount_wan, turnover_pct, pe_ttm, pb, mcap_yi, float_mcap_yi, limit_up, limit_down, vol_ratio, pe_static, quote_time, is_stale, stale_reason?}}

    quote_time 是腾讯给的成交时间(交易所当地时间,原样):A股 20261009110653、港股 2026/10/09 10:51:51、美股 2026-10-08 16:00:01。
    节假日里它停在节前最后一个交易日,首页「当日盈亏」靠它判断这份行情属于哪一天。
    """
    if isinstance(codes, str):
        codes = [x for x in codes.replace(" ", "").split(",") if x]
    prefixed, key_of = [], {}
    for c in codes:
        p = tencent_prefix(c)
        prefixed.append(p)
        key_of[p] = c
    r = http_get("https://qt.gtimg.cn/q=" + ",".join(prefixed), headers=_HDR, timeout=10, encoding="gbk", ext="txt")
    r.raise_for_status()
    result: dict = {}
    for line in r.text.strip().split(";"):
        if not line.strip() or "=" not in line or '"' not in line:
            continue
        key = line.split("=")[0].split("_")[-1]
        vals = line.split('"')[1].split("~")
        if len(vals) < 53:
            continue
        code = key_of.get(key, key[2:])
        q = {"name": vals[1], "price": _f(vals, 3), "last_close": _f(vals, 4), "open": _f(vals, 5), "change_amt": _f(vals, 31), "change_pct": _f(vals, 32), "high": _f(vals, 33), "low": _f(vals, 34),
             "amount_wan": _f(vals, 37), "turnover_pct": _f(vals, 38), "pe_ttm": _f(vals, 39), "amplitude_pct": _f(vals, 43), "float_mcap_yi": _f(vals, 44), "mcap_yi": _f(vals, 45), "pb": _f(vals, 46),
             "limit_up": _f(vals, 47), "limit_down": _f(vals, 48), "vol_ratio": _f(vals, 49), "pe_static": _f(vals, 52), "quote_time": vals[30].strip(), "query": key}
        layout = _GLOBAL_LAYOUT.get(key[:2].lower())
        if layout:
            q["pb"] = _opt(vals, layout["pb"], zero_is_missing=True)   # 真实公司市净率不会恰好是 0
            q["turnover_pct"] = _opt(vals, layout["turnover_pct"])
            for k in _NOT_IN_GLOBAL:
                q[k] = None
        # 成交额 / 现价 / 昨收任一缺失:判断不了,不标僵尸(未知 ≠ 停牌)
        q["is_stale"] = bool(q["amount_wan"] == 0 and q["price"] is not None and q["price"] == q["last_close"] and q["price"] > 0)
        if q["is_stale"] and key[2:4] in ("43", "83", "87"):
            q["stale_reason"] = "北交所老号段,多数已迁至 920xxx,请按名称反查现行代码"
        elif q["is_stale"]:
            q["stale_reason"] = "成交量为 0(停牌 / 未开盘 / 废码),报价非当日真实成交"
        result[code] = q
    return result


def tencent_quote(code: str) -> dict:
    """单标的(个股 / 指数 / ETF 皆可,可带 sh/sz/bj 前缀)。"""
    return tencent_quotes([code])


def ah_premium(code: str, side: str = "A") -> dict:
    """A / H 两地上市比价:A 股代码(side=A)或港股代码(side=H)→ 东财 F10 查另一边 → 腾讯**一次请求**取 A 股、H 股、港元兑人民币三条报价。
    premium_pct = (A 股价 ÷ (H 股价 × 港元兑人民币) − 1) × 100,正数 = A 股比 H 股贵。三个原值和各自时间戳都返回,时间不同步(A 股 15:00 收、港股 16:10 收、汇率实时)写在 note。
    没有另一边 → {"pair": None}(源里查不到对应的 A / H 股,不是 0 溢价)。"""
    from sources.eastmoney import ah_pair
    pair = ah_pair(code, side)
    if not pair:
        return {"pair": None, "query": str(code), "side": side}
    a_key, h_key = f"{pair['a_market'].lower()}{pair['a_code']}", f"r_hk{pair['h_code']}"
    r = http_get(f"https://qt.gtimg.cn/q={a_key},{h_key},whHKDCNY", headers=_HDR, timeout=10, encoding="gbk", ext="txt")
    r.raise_for_status()
    lines = {}
    for line in r.text.strip().split(";"):
        if "=" in line and '"' in line:
            lines[line.split("=")[0].strip().replace("v_", "", 1)] = line.split('"')[1].split("~")

    def _num(vals, i):
        try:
            v = float(vals[i])
            return v if v > 0 else None  # 腾讯用 0 / 空表示没有报价
        except (ValueError, IndexError, TypeError):
            return None

    a, h, fx = lines.get(a_key) or [], lines.get(h_key) or [], lines.get("whHKDCNY") or []
    a_price, h_price, rate = _num(a, 3), _num(h, 3), _num(fx, 3)
    a_amt = _num(a, 37)
    out = {"pair": pair, "a_price": a_price, "a_time": a[30] if len(a) > 30 else "", "a_traded": a_amt is not None,
           "h_price": h_price, "h_time": h[30] if len(h) > 30 else "", "hkdcny": rate, "fx_time": fx[5] if len(fx) > 5 else "", "premium_pct": None, "ah_ratio": None}
    if a_price and h_price and rate:
        out["ah_ratio"] = round(a_price / (h_price * rate), 4)
        out["premium_pct"] = round((out["ah_ratio"] - 1) * 100, 2)
    return out


# ---------- 排行榜接口(getBoardRankList / pt/getRank):个股主力净额榜 & 全市场行业分组 ----------
#: 东财 push2/clist 通道 2026-12-11 起成片故障(6.5+ 小时,同主机 stock/get、push2his、datacenter-web 都 200),
#: 腾讯排行接口零鉴权存活,做盯盘三个读数的备源。口径(2026-12-11 spark + 本机实测):
#: zljlr 主力净额(万元)= 超大单 + 大单,逐笔口径:单笔 ≥ 20 万元或 ≥ 6 万股判为主力;
#: 与东财 f62 实测近乎一致(四川长虹 179893.93 万 vs f62=18.02 亿)但**非同源**;北交所股 zljlr=0.00(无资金流),照实不掩。
_TX_RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList"
_TX_PT_RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank"
_TX_PAGE = 200          # getBoardRankList / pt/getRank 的 count 上限(实测 offset 翻页有效)
_TX_APPVER = "11.17.0"
#: 行业分组:逐板成分约 160-190 个请求,3 并发 + 0.2s 共享礼貌间隔,目标首趟 ≤ 2 分钟
_TX_WORKERS = 3
_TX_PACE_S = 0.2
#: 翻页安全阀:aStock 全市场现约 5.6 千只(实测 total=5583,28 页);单个板块最大几百只;hy2 板块约 124 个
_TX_SCAN_LIMIT = 12_000
_TX_BOARD_LIMIT = 3_000
_TX_PT_LIMIT = 2_000
#: 无行业板块的股票归这组(与东财源同标签,视图不区分备源时读法一致)
_TX_UNCATEGORIZED = "未分组"


def _tx_num(v) -> Optional[float]:
    """腾讯排行接口字段全是字符串("179893.93" / "0.00"):取不到 / 空 / 非数 → None,不当 0。"""
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x == x else None


def _tx_bare_code(code) -> str:
    """'sh600839' → '600839'(镜像东财行的裸六位代码);无前缀原样。"""
    c = str(code or "")
    return c[2:] if len(c) > 2 and c[:2].isalpha() else c


def _tx_json(url: str, params: dict) -> dict:
    """腾讯排行请求:code != 0 → 带 msg 抛错(不静默当空);响应落盘走 http_get。"""
    r = http_get(url, params=params, headers=_HDR, timeout=15)
    r.raise_for_status()
    d = r.json()
    if d.get("code") != 0:
        raise RuntimeError(f"腾讯排行接口 code={d.get('code')} msg={d.get('msg')}")
    return d.get("data") or {}


def _tx_rank_page(board_code: str, sort_type: str, direct: str, offset: int, count: int = _TX_PAGE) -> tuple[list, int]:
    """一页排行 → (rank_list, total)。sort_type=netMainIn 按主力净额排;direct=down 流入向 / up 流出向。"""
    d = _tx_json(_TX_RANK_URL, {"_appver": _TX_APPVER, "board_code": board_code, "sort_type": sort_type,
                                "direct": direct, "offset": str(offset), "count": str(count)})
    return d.get("rank_list") or [], int(d.get("total") or 0)


def _tx_rank_paged(board_code: str, sort_type: str, direct: str, top_n: int) -> tuple[list, int, Optional[int]]:
    """排行分页:offset 按已取行数推进;页大小以第一页实际为准(照 clist pz=200 只回 100 的教训),短页 / 空页停。
    返回 (items[:top_n], total, expected);expected = min(top_n, total),行数少于它就是半份。"""
    items, total = _tx_rank_page(board_code, sort_type, direct, 0)
    page_size = len(items) or 1
    while len(items) < top_n and not (total and len(items) >= total):
        more, t = _tx_rank_page(board_code, sort_type, direct, len(items))
        total = max(t, total)
        if not more:
            break
        items += more
        if len(more) < page_size:   # 不满一页 = 最后一页
            break
    expected = min(top_n, total) if total else None
    return items[:top_n], max(total, len(items)), expected


def _tx_stock_row(it: dict, rank: int) -> dict:
    """getBoardRankList 条目 → 镜像 eastmoney.stock_fund_flow_rank 的行:万元 × 1e4 → 元、亿 × 1e8 → 元。
    industry = None(腾讯没有 f100,视图打「缺行业」badge);北交所 zljlr=0.00 照实;main_pct = zljlr / turnover × 100。
    行形状严格对齐东财版:不多加 suspended / volume —— 东财行没有这些字段,停牌由视图按 pct 判。"""
    zljlr = _tx_num(it.get("zljlr"))        # 万元
    turnover = _tx_num(it.get("turnover"))  # 万元
    zsz = _tx_num(it.get("zsz"))            # 亿元
    zxj = _tx_num(it.get("zxj"))
    main_pct = round(zljlr / turnover * 100, 4) if zljlr is not None and turnover else None
    return {"rank": rank, "code": _tx_bare_code(it.get("code")), "name": str(it.get("name") or ""), "industry": None,
            "price": zxj, "change_pct": _tx_num(it.get("zdf")),
            "amount": turnover * 1e4 if turnover is not None else None,
            "mcap": zsz * 1e8 if zsz is not None else None,
            "main_net": zljlr * 1e4 if zljlr is not None else None, "main_pct": main_pct}


def stock_fund_flow_rank(direction: str = "in", top_n: int = 100) -> dict:
    """个股主力净额榜(腾讯 getBoardRankList,沪深京 A 股;em_stock_fund_flow_rank 的**备源**)。

    direction=in → 净流入榜(sort_type=netMainIn, direct=down)/ out → 净流出榜(direct=up)。
    count 上限 200/页:top_n ≤ 200 单请求,top_n > 200 才翻页(实测 offset 翻页有效)。
    行镜像东财版(见 _tx_stock_row):主力净额 = 超大 + 大单(逐笔:单笔 ≥ 20 万元或 ≥ 6 万股判为主力),
    与东财 f62 实测近乎一致但非同源;分钟级延迟。🔴 客观公开榜单 —— 非推荐、非预测。
    mapper 复用 em_stock_fund_flow_rank,视图复用同一套行映射。
    """
    if direction not in ("in", "out"):
        raise ValueError(f"direction 须为 in / out,收到 {direction!r}")
    top_n = max(1, int(top_n))
    direct = "down" if direction == "in" else "up"
    items, total, expected = _tx_rank_paged("aStock", "netMainIn", direct, top_n)
    rows = [_tx_stock_row(it, i + 1) for i, it in enumerate(items)]
    short = expected is not None and len(rows) < expected
    return {"direction": direction, "top_n": top_n, "total": total, "expected": expected, "rows": rows,
            "status": "partial" if short else "ok"}


def _tx_map_stock(it: dict) -> dict:
    """排行条目 → 云图分组里的股票(镜像 eastmoney.stock_industry_map 的 stock):
    pct = zdf;zxj 为 0.00(停牌 / 无报价)→ pct = None 记 suspended,不填 0;zdf 缺失 → None,同样不填 0。"""
    zxj = _tx_num(it.get("zxj"))
    pct = None if zxj == 0 else _tx_num(it.get("zdf"))
    turnover = _tx_num(it.get("turnover"))
    zsz = _tx_num(it.get("zsz"))
    return {"code": _tx_bare_code(it.get("code")), "name": str(it.get("name") or ""), "pct": pct,
            "mcap": zsz * 1e8 if zsz is not None else None,
            "amount": turnover * 1e4 if turnover is not None else None,
            "suspended": pct is None}


def _tx_pt_boards() -> list:
    """pt/getRank hy2:腾讯二级行业板块清单(实测 total=124,count=200 一次全回;超上限按 offset 翻页)。[(pt 代码, 板块名)]"""
    items: list = []
    total = 0
    while len(items) < _TX_PT_LIMIT:
        d = _tx_json(_TX_PT_RANK_URL, {"board_type": "hy2", "sort_type": "netMainIn", "direct": "down",
                                       "offset": str(len(items)), "count": str(_TX_PAGE)})
        more = d.get("rank_list") or []
        total = int(d.get("total") or 0)
        if not more:
            break
        items += more
        if len(more) < _TX_PAGE or (total and len(items) >= total):
            break
    return sorted(((str(x.get("code") or ""), str(x.get("name") or "")) for x in items if x.get("code")))


def _tx_dedupe(items: list) -> list:
    """按裸代码去重(保留首次出现):同一份列表里同一只股出现两次 = 翻页途中排序漂移的产物,不是两只股。"""
    seen: set = set()
    out: list = []
    for it in items:
        code = _tx_bare_code(it.get("code"))
        if code and code in seen:
            continue
        if code:
            seen.add(code)
        out.append(it)
    return out


def _tx_board_rows(pt_code: str) -> tuple[list, Optional[tuple]]:
    """单板块成分列表(count=200 翻页;电子实测 497 只 = 3 页)。成分条目带 zdf / zsz / turnover / zxj。
    🔴 按主力净额排序的列表盘中会动:翻页途中名次漂移可能让同一只股落进两页 —— 按代码去重,别数两次。
    🔴 页大小以第一页实际为准(照 clist pz=200 只回 100 的教训),短页 / 空页停;收完对上游声明的 total 核账 ——
    原始收数(漂移重复也算收满)不够声明总数 = 页中途断了。返回 (成分行, 断页说明):断页说明 = (去重后只数, 声明总数),
    调用方写进 board_note,别拿半份成分冒充全份。"""
    items: list = []
    total: Optional[int] = None
    page_size: Optional[int] = None
    while len(items) < _TX_BOARD_LIMIT:
        page, t = _tx_rank_page(pt_code, "netMainIn", "down", len(items))
        if total is None:
            total = t
        if not page:
            break
        if page_size is None:
            page_size = len(page)
        items += page
        if total and len(items) >= total:
            break
        if len(page) < page_size:   # 不满一页 = 最后一页(与 _tx_rank_paged 同款)
            break
    rows = _tx_dedupe(items)
    short = (len(rows), total) if total and len(items) < total else None
    return rows, short


def _tx_board_members(boards: list, retries: int = 2) -> tuple[dict, list, list]:
    """逐板块成分:3 并发 + 0.2s 共享礼貌间隔;单板块失败重试 retries 次,仍失败记原因、不拖垮别的板块。
    contextvars.copy_context() 让工作线程里的 http_get 仍落进同一个 capture(与 rss.py 同款)。
    返回 ({pt 代码: 成分行}, [失败说明], [断页说明]) —— 断页 = 成分页中途断了、没到上游声明总数;
    拿到的部分照进组,缺的会被算进未分组;两种都写 board_note,不静默冒充全份。"""
    members: dict = {}
    failures: list = []
    partials: list = []
    pace = threading.Lock()
    last = [0.0]

    def fetch(board: tuple) -> tuple:
        pt, name = board
        err: Optional[str] = None
        rows: list = []
        short: Optional[tuple] = None
        for _ in range(retries + 1):
            with pace:
                wait = _TX_PACE_S - (time.monotonic() - last[0])
                if wait > 0:
                    time.sleep(wait)
                last[0] = time.monotonic()
            try:
                rows, short = _tx_board_rows(pt)
                err = None
                break
            except Exception as e:  # noqa: BLE001  单板块失败不拖垮全市场
                err = f"{type(e).__name__}: {str(e)[:120]}"
        return pt, name, rows, err, short

    with ThreadPoolExecutor(max_workers=_TX_WORKERS) as ex:
        # 🔴 每个任务各拷一份上下文:同一个 Context 对象不能被多个线程同时 enter(实测 RuntimeError)。
        #    拷贝发生在主线程 → 每份都带着 fetch_endpoint 设好的 capture,线程里的 http_get 仍落进同一份 raw。
        for f in [ex.submit(contextvars.copy_context().run, fetch, b) for b in boards]:
            pt, name, rows, err, short = f.result()
            if err is not None:
                failures.append(f"{name}({pt}):{err}")
            else:
                members[pt] = rows
                if short:
                    partials.append(f"{name}({pt}):只拿到 {short[0]}/{short[1]} 只")
    return members, failures, partials


def _tx_astock_scan() -> tuple[list, int, bool]:
    """aStock 全市场扫一遍(~28 页 × 200,实测 total=5583):给 totals.count 声明,并 join 出未分组
    (北交所等没有行业板块的)。页大小以第一页实际为准,短页 / 空页停。返回 (股票, total, short)。"""
    items: list = []
    total = 0
    while len(items) < _TX_SCAN_LIMIT:
        page, t = _tx_rank_page("aStock", "netMainIn", "down", len(items))
        total = max(t, total)
        if not page:
            break
        items += page
        if total and len(items) >= total:
            break
        if len(page) < _TX_PAGE:
            break
    items = _tx_dedupe(items)   # 同上:盘中排序漂移可能让同一只股落进两页
    expected = min(_TX_SCAN_LIMIT, total) if total else None
    short = (expected is not None and len(items) < expected) or bool(total and len(items) < total)
    return items, total, short


def industry_map() -> dict:
    """全市场行业分组(腾讯 hy2 口径;em_stock_industry_map / 市场云图的**备源**)。

    三步:① pt/getRank hy2 板块清单(约 124 个);② 逐板块 getBoardRankList 成分(3 并发 + 0.2s 间隔,首趟约 1-3 分钟);
    ③ aStock 全市场扫一遍(~28 页)join 出未分组(北交所等无行业板块的)并给 totals.count 声明。
    行业 = 腾讯 hy2 二级分类(≠ 东财 f100 申万式、≠ 新浪,不互相比);board_code = pt 代码,视图按同一套分组消费。
    🔴 停牌 / 无报价(zxj 为 0.00)→ pct = None 记 suspended,不填 0、不进 up / down / flat;zdf 缺失 → None。
    单板块成分没取到、或成分页中途断(没到上游声明总数)→ board_note 分别写明(缺的成分会被算进未分组),不冒充对上了。
    🔴 盘中按净额排的列表在动:扫描 / 成分页都会漂(去重防双计)。partial 看**最终总体**够不够上游声明的总数,
    不够时 totals.count 报实际拿到的只数;总体补齐(板块成分恰好补上扫描漏的)就算取全,不误报 partial。
    信封镜像 eastmoney.stock_industry_map,mapper 复用 em_stock_industry_map。
    """
    boards = _tx_pt_boards()
    members, failures, partials = _tx_board_members(boards)
    scan, scan_total, _scan_short = _tx_astock_scan()
    member_codes = {_tx_bare_code(it.get("code")) for rows in members.values() for it in rows}
    member_codes.discard("")
    groups: list = []
    for pt, name in boards:
        stocks = [_tx_map_stock(it) for it in members.get(pt) or []]
        if stocks:
            groups.append({"industry": name, "board_code": pt, "stocks": stocks})
    uncat = [_tx_map_stock(it) for it in scan if _tx_bare_code(it.get("code")) and _tx_bare_code(it.get("code")) not in member_codes]
    if uncat:
        groups.append({"industry": _TX_UNCATEGORIZED, "board_code": None, "stocks": uncat})
    # 组按合计市值降序(云图的面积口径),同市值按只数、再按名字 —— 与东财源同一套稳定排序
    groups.sort(key=lambda g: (-sum(s["mcap"] or 0 for s in g["stocks"]), -len(g["stocks"]), g["industry"]))
    # 涨跌 / 停牌计数按去重后的股票算(一只股同时落在两个板块成分里时只数一次)
    pop: dict = {}
    for g in groups:
        for s in g["stocks"]:
            if s["code"]:
                pop.setdefault(s["code"], s)
    up = down = flat = suspended = 0
    for s in pop.values():
        pct = s["pct"]
        if pct is None:
            suspended += 1
        elif pct > 0:
            up += 1
        elif pct < 0:
            down += 1
        else:
            flat += 1
    # partial 口径按**最终总体**(板块成分 ∪ 未分组,去重后)算,不按 aStock 扫描单独算:盘中按净额排的列表在动,
    # offset 翻页会重 / 漏,扫描去重后可能短一截 —— 但板块成分页可能恰好补上漏的那几只(2026-12-11 盘中实测:
    # 扫描去重后短,总体 5583 = 上游声明总数)。总体达到声明总数就是取全了;不足才 partial,totals.count
    # 改报实际拿到的只数 —— 映射层「上游共 total 只,只拿到 count 只」的理由才读得通(别出现「只拿到 5583」的自相矛盾)。
    # 板块成分失败**不**把 status 打成 partial:那是 board_note 的事,理由各说各的,别混进「分页没取完」。
    complete = (not scan_total) or len(pop) >= scan_total
    totals = {"up": up, "down": down, "flat": flat, "suspended": suspended,
              "count": (scan_total if complete else len(pop)) or len(pop), "uncategorized": len(uncat)}
    notes: list = []
    if failures:
        shown = ";".join(failures[:5]) + ("…" if len(failures) > 5 else "")
        notes.append(f"{len(failures)} 个板块的成分清单没取到:{shown};这些板块的成分会被算进未分组")
    if partials:
        shown_p = ";".join(partials[:5]) + ("…" if len(partials) > 5 else "")
        notes.append(f"{len(partials)} 个板块的成分页中途断了:{shown_p};没取到的会被算进未分组")
    board_note = ";".join(notes) or None
    expected = min(_TX_SCAN_LIMIT, scan_total) if scan_total else None
    return {"groups": groups, "totals": totals, "total": scan_total, "fetched": len(scan), "expected": expected,
            "board_count": len(boards), "board_note": board_note, "status": "ok" if complete else "partial"}

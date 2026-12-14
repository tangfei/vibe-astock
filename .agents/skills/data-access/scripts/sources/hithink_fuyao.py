"""同花顺官方金融数据 API(扶摇,HiThink-Tech-Org/Financial-API):A 股涨停 / 跌停 / 炸板池、连板天梯、涨停统计、异动监控、交易日历。

- REST GET `https://fuyao.aicubes.cn/api/a-share/...`,请求头 `X-api-key`;key 读环境变量 `HITHINK_FINANCE_API_KEY`
  (可选 `HITHINK_FINANCE_BASE_URL` 换代理 / 测试地址)。key 缺失时抛 RuntimeError;注册表 `auth_env` 守卫会先拦(明确 failed)。
- 统一信封 `{code,message,request_id,data}`:HTTP 200 且 code==0 才算成功;业务错误(1002 排序字段 / 1003 分页等)
  抛 RuntimeError,带 message 与 request_id。
- 字段按源原样,单位不换算:价格 / 金额单位元,`price_change_ratio_pct` / `turnover_ratio_pct` 已乘 100,
  `seal_rate` / `promotion_rate` 是小数比例;`null` = 未披露(上游空串标准化为 null),**不补零**。
- 分页从 1 起:三个池子 size≤200,异动监控 size≤30。
- 端点契约见 `.agents/skills/hithink-finance/references/api/a-share/`(vendor 自上游,MIT);对外正文署名「按同花顺金融数据 API」。
"""
from __future__ import annotations

import os
import sys
from datetime import datetime
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from common import TZ_SH  # noqa: E402
from sources._http import _RateLimiter, http_get  # noqa: E402

_LIMIT = _RateLimiter(2)  # 契约未标 QPS:保守限流,翻页最多 2 请求/秒

_A_SHARE = "/api/a-share/special-data"


def _base() -> str:
    return os.environ.get("HITHINK_FINANCE_BASE_URL", "https://fuyao.aicubes.cn").rstrip("/")


def _key() -> str:
    key = os.environ.get("HITHINK_FINANCE_API_KEY", "")
    if not key:
        raise RuntimeError("需要环境变量 HITHINK_FINANCE_API_KEY(同花顺金融数据 API / 扶摇)")
    return key


def day_ms(day: str) -> int:
    """YYYY-MM-DD / YYYYMMDD → 该交易日 Asia/Shanghai 零点的毫秒戳(池子类接口的 `date_ms` 入参)。"""
    s = str(day or "").strip().replace("-", "")
    if len(s) != 8 or not s.isdigit():
        raise ValueError(f"日期要写成 YYYY-MM-DD 或 YYYYMMDD,收到 {day!r}")
    return int(datetime.strptime(s, "%Y%m%d").replace(tzinfo=TZ_SH).timestamp() * 1000)


def _get(path: str, params: Optional[dict] = None, timeout: int = 20) -> dict:
    _LIMIT.wait()
    r = http_get(f"{_base()}{path}", params=params, headers={"X-api-key": _key()}, timeout=timeout)
    if r.status_code != 200:
        raise RuntimeError(f"扶摇 HTTP {r.status_code}: {r.text[:200]}")
    env = r.json()
    if env.get("code") != 0:
        raise RuntimeError(f"扶摇错误 code={env.get('code')}: {str(env.get('message', ''))[:160]} (request_id {str(env.get('request_id', ''))[:40]})")
    data = env.get("data")
    if not isinstance(data, dict):
        raise RuntimeError(f"扶摇响应 data 不是对象: {str(data)[:120]}")
    return data


def _paged(path: str, params: dict, size: int, max_pages: int = 50) -> list[dict]:
    """翻页取全量:size 取契约上限;翻页期间 total 变动 = 名单在变,报错不交半份;翻满上限也报错。"""
    items: list[dict] = []
    total: Optional[int] = None
    for page in range(1, max_pages + 1):
        data = _get(path, {**params, "page": page, "size": size})
        rows = [r for r in (data.get("item") or []) if isinstance(r, dict)]
        pag = data.get("pagination") or {}
        t = pag.get("total")
        if isinstance(t, int):
            if total is not None and t != total:
                raise ValueError(f"{path} 翻页期间名单变了(total {total} → {t}),请重试")
            total = t
        if not rows:
            break
        items.extend(rows)
        if pag.get("has_next") is False or (isinstance(total, int) and len(items) >= total):
            break
    else:
        raise ValueError(f"{path} 翻页超过 {max_pages} 页上限,不交半份名单")
    return items


def historical_daily_batch(codes: Optional[list[str]] = None, start: str = "", end: str = "") -> dict:
    """Bounded daily price sample using the official batch contract."""
    import re

    if not isinstance(codes, list) or not 1 <= len(codes) <= 10 or any(
        not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}\.(SH|SZ|BJ)", code) for code in codes
    ) or len(set(codes)) != len(codes):
        raise ValueError("需要 1 至 10 个不同的完整 A 股代码")
    first, last = day_ms(start), day_ms(end)
    if not 0 <= last - first <= 120 * 86_400_000:
        raise ValueError("日线样本窗口最多 120 个自然日")
    data = _get("/api/a-share/prices/historical-batch", {
        "thscodes": ",".join(codes), "interval": "1d", "adjust": "forward",
        "start": first, "end": last + 86_400_000 - 1,
    })
    if data.get("interval") != "1d" or data.get("adjust") != "forward" or not isinstance(data.get("item"), list):
        raise ValueError("扶摇日线响应口径不匹配")
    return {"start": start, "end": end, "item": data["item"], "requested": codes}


def limit_up_pool(date_ms: Optional[int] = None, sort_field: str = "limit_up_time", sort_dir: str = "desc") -> list[dict]:
    """涨停股票池(全部连板 + 主板 / 创业板 / 科创板 / 北交所):涨停时间 / 原因 / 连板天数 / 封单额等。date_ms 缺省 = 服务端当前自然日。"""
    params: dict = {"sort_field": sort_field, "sort_dir": sort_dir}
    if date_ms is not None:
        params["date_ms"] = int(date_ms)
    return _paged(f"{_A_SHARE}/limit-up-pool", params, 200)


def limit_break_pool(date_ms: Optional[int] = None) -> list[dict]:
    """炸板股票池:开板次数 / 换手率 / 成交额等(接口直接消费炸板集合,不做归因)。"""
    params: dict = {}
    if date_ms is not None:
        params["date_ms"] = int(date_ms)
    return _paged(f"{_A_SHARE}/limit-break-pool", params, 200)


def limit_down_pool(date_ms: Optional[int] = None) -> list[dict]:
    """跌停股票池:首次 / 最后跌停时间与换手率等。"""
    params: dict = {}
    if date_ms is not None:
        params["date_ms"] = int(date_ms)
    return _paged(f"{_A_SHARE}/limit-down-pool", params, 200)


def limit_up_ladder() -> dict:
    """连板天梯:近 30 个交易日 × 6 个板位(每板位 ≤4 只),无入参。返回 data{timestamp,window,item}。"""
    return _get(f"{_A_SHARE}/limit-up-ladder")


def limit_up_statistics(date: Optional[str] = None) -> dict:
    """涨停强度与晋级统计:封板率 / 涨停打开家数 / 页面板数档位(含晋级率)/ 精确连板家数。
    date=YYYY-MM-DD(近一年);缺省用服务端当天或最近交易日。返回里 trade_date 要核对请求日期。"""
    params: dict = {"date": date} if date else {}
    return _get(f"{_A_SHARE}/limit-up-statistics", params or None)


def abnormal_monitor_list(state: str = "current", page: int = 1, size: int = 30) -> dict:
    """异动监控名单:current / history;size 1..30。返回 data{item,pagination{page,size,total,has_next}}。
    thscode / name 可能为 null(源未披露),原样保留不补。"""
    if state not in ("current", "history"):
        raise ValueError("state 要写成 current 或 history")
    size = int(size)
    if not 1 <= size <= 30:
        raise ValueError("size 要写成 1..30")
    return _get(f"{_A_SHARE}/abnormal-monitor-list", {"state": state, "page": max(1, int(page)), "size": size})


def trading_days() -> list[dict]:
    """A 股近一年交易日序列:固定窗口 [今日−1 年, 今日](Asia/Shanghai),升序。item: {date_ms, date(yyyyMMdd)}。"""
    data = _get("/api/a-share/calendar/trading-days")
    return [x for x in (data.get("item") or []) if isinstance(x, dict)]

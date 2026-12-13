/**
 * 市场级方向读数(条件命中率,calc/SPEC.md §2e)的取数与共用常量。
 * direction 来自 GET /view/tpo_profile 的 direction 键:端点用日 K 算 calc.tpo.conditional_up_rate
 * (details 摊平到顶层,形状照 components/DirectionReadCard 的契约);取不到 / 端点没给 → null,
 * 卡片如实不出现,不拿别的数冒充、不显示成 0(原因在端点的 direction_error,卡片契约只收 direction,这里不重复上屏)。
 * 量化研究两个分页与盯盘实时动态共用基准指数(沪深300 —— 与 orchestrator quant/crowding.ts 的
 * 风格超额基准 BENCHMARK 同一代码);渲染统一走 DirectionReadCard,口径只写一处。
 */
import { useEffect, useRef, useState } from "react";
import type { DirectionRead } from "../components/DirectionReadCard";
import { backend } from "./backend.ts";

/** 方向读数的基准指数:沪深300(sh000300 —— lib/api.ts CN_INDEX_SPECS 与量化研究风格超额基准同款写法) */
export const DIRECTION_BENCHMARK = "sh000300";

/** 卡片脚注那句:量化研究 / 盯盘实时动态共用一个口径(市场级 = 基准指数日 K,不是逐只个股) */
export const DIRECTION_CARD_NOTE = "市场级条件命中率方向读数(基准指数日 K)";

/** tpo_profile 视图响应里只消费 direction 键(其余字段归四度空间页) */
interface TpoDirectionResponse { direction?: DirectionRead | null }

/**
 * 方向读数取数:换标的、段头刷新(refreshNonce)时作废旧请求;失败落 null(卡片如实不出现)。
 * 日 K 口径、一天一条读数 —— 不跟行情轮询走:挂载取一次,段头刷新按钮再带 refresh=1 现取。
 */
export function useTpoDirection(symbol: string = DIRECTION_BENCHMARK, refreshNonce = 0): DirectionRead | null {
  const [dir, setDir] = useState<DirectionRead | null>(null);
  const seenNonce = useRef(refreshNonce);
  useEffect(() => {
    const refresh = seenNonce.current !== refreshNonce;
    seenNonce.current = refreshNonce;
    const ctl = new AbortController();
    // 重取时先收起来:不拿上一次(可能是旧刷新Nonce)的读数冒充新的
    if (refresh) setDir(null);
    backend.tpoProfile<TpoDirectionResponse>({ symbol, refresh }, ctl.signal)
      .then((data) => { if (!ctl.signal.aborted) setDir(data?.direction ?? null); })
      .catch(() => { if (!ctl.signal.aborted) setDir(null); });
    return () => { ctl.abort(); };
  }, [symbol, refreshNonce]);
  return dir;
}
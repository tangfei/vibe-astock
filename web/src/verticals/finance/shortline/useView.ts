/**
 * 情绪复盘的其余分页(近 5 天 / 情绪历史 / 明日验证 / 涨停样本 / 结构变化)各取一个后端视图。
 * 换日期、换窗口时作废旧请求;页面右上角「刷新」让当前分页带 refresh=1 重取一次。
 * 当下口径的视图(板块 / 个股资金流、指数贡献、市场云图)走 useNowView:不发 date,后端本就忽略它。
 */
import { useEffect, useRef, useState } from "react";
import { backend, type ShortlineViewId } from "@/lib/backend";
import { cleanReason } from "./api";

/** `stale`:静默重读没取到,`data` 是上一次取到的内容;`busy`:正带着旧内容重取(ViewSlot 的遮罩层看它) */
export type ViewState<T> = { state: "loading" } | { state: "done"; data: T; stale?: string; busy?: boolean } | { state: "failed"; why: string };

/** 视图的额外查询参数:指数贡献看哪个指数、云图用哪个面积口径。两个都进依赖数组 —— 换了必须重取 */
export interface ViewExtra { index?: string; metric?: string }
interface BackgroundRefresh<T> {
  unavailable: (data: T) => string | null;
}

/**
 * 重读失败怎么落。静默重读(保存后重读、AI 复盘写作中每 3 秒一次)已有内容就留着,只另记一句这次没取到:
 * 换成「失败」会让写作中的进度消失、轮询也跟着停(轮询看的是上一次取到的 run 写完没有)。
 */
export function failedView<T>(prev: ViewState<T>, why: string, quiet: boolean): ViewState<T> {
  return quiet && prev.state === "done" ? { state: "done", data: prev.data, stale: why } : { state: "failed", why };
}

/**
 * 取数体:复盘各分页和当下口径的分页共用。
 * - `day` 为 null 且不是当下口径时不取(复盘日还没定下来,取也白取);
 * - `now` = 当下口径:不发 date(资金流 / 云图 / 指数贡献后端本就忽略 date),也不被日子卡住;
 * - 段头刷新(refreshNonce)带 refresh=1 现取;reload() 是静默重读,已有内容先留着。
 */
function useViewFetch<T>(id: ShortlineViewId, day: string | null, days: number | undefined, extra: ViewExtra | undefined, refreshNonce: number, onBusy: ((busy: boolean) => void) | undefined, now: boolean, background?: BackgroundRefresh<T>) {
  const [st, setSt] = useState<ViewState<T>>({ state: "loading" });
  const [reloads, setReloads] = useState(0);
  const seenNonce = useRef(refreshNonce);
  const seenReloads = useRef(reloads);
  // 拆成原始值再进依赖数组:extra 每次渲染都是新对象,直接放进去会每帧重取
  const index = extra?.index;
  const metric = extra?.metric;
  const scope = JSON.stringify([id, now, day, days, index, metric]);
  const seenScope = useRef(scope);
  useEffect(() => {
    if (!now && !day) return;
    const refresh = seenNonce.current !== refreshNonce;
    seenNonce.current = refreshNonce;
    // 保存后重读:先留着旧内容(编辑框和「已保存」提示不闪掉),新的回来再换
    const quiet = seenScope.current === scope && (seenReloads.current !== reloads || (background !== undefined && refresh));
    seenScope.current = scope;
    seenReloads.current = reloads;
    const ctl = new AbortController();
    // 非静默重取:整块换「加载中」;静默重读 / 轮询:旧内容留着,标 busy(ViewSlot 铺遮罩层)
    if (!quiet) setSt({ state: "loading" });
    else setSt((prev) => prev.state === "done" ? { ...prev, busy: true } : background ? { state: "loading" } : prev);
    const clearBusy = () => setSt((prev) => (prev.state === "done" && prev.busy ? { ...prev, busy: false } : prev));
    onBusy?.(true);
    backend.shortlineView<T>(id, { date: now ? undefined : day ?? undefined, days, refresh, index, metric }, ctl.signal)
      .then((data) => {
        if (ctl.signal.aborted) return;
        const why = quiet ? background?.unavailable(data) : null;
        setSt((prev) => why && prev.state === "done" && !background?.unavailable(prev.data)
          ? { state: "done", data: prev.data, stale: why }
          : { state: "done", data });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        const why = cleanReason(e instanceof Error ? e.message : String(e));
        setSt((prev) => failedView(prev, why, quiet));
      })
      .finally(() => { if (!ctl.signal.aborted) { onBusy?.(false); clearBusy(); } });
    return () => { ctl.abort(); onBusy?.(false); clearBusy(); };
    // onBusy 是父组件的 setState,不会变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, now, day, days, index, metric, scope, refreshNonce, reloads, background]);
  /** 写完(保存条件、登记事件)后重读一遍,不带 refresh */
  const reload = () => setReloads((n) => n + 1);
  return [st, reload] as const;
}

export function useShortlineView<T>(id: ShortlineViewId, day: string | null, days: number | undefined, refreshNonce: number, onBusy?: (busy: boolean) => void, extra?: ViewExtra) {
  return useViewFetch<T>(id, day, days, extra, refreshNonce, onBusy, false);
}

/**
 * 当下口径的视图(资金流、指数贡献、市场云图):不发 date,后端忽略它 —— 独立分页没有盯盘轮询给的 date,
 * 照 useShortlineView 那样先 `if (!day) return` 会永远停在「加载中」。
 * extra(指数、面积口径)进依赖数组:换了指数或口径必须重取,不然静默显示上一个的数。
 */
export function useNowView<T>(id: ShortlineViewId, extra: ViewExtra | undefined, refreshNonce: number, onBusy?: (busy: boolean) => void, background?: BackgroundRefresh<T>) {
  return useViewFetch<T>(id, null, undefined, extra, refreshNonce, onBusy, true, background);
}

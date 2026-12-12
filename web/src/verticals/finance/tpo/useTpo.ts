/**
 * 四度空间面板的取数:GET /view/tpo_profile(symbol 必填,day / period 可选,刷新带 refresh=1)。
 * 换标的、换日子、换档位时作废旧请求;段头刷新(refreshNonce)让当前查询带 refresh=1 重取一次。
 * 取数体照 shortline/useView.ts 的 useViewFetch 同款(视图文件是排除项,只读类型不读实现):
 * ViewState / failedView 从那里借,请求构造自己写(TPO 的查询参数和短线视图不同,不进 ShortlineViewId)。
 */
import { useEffect, useRef, useState } from "react";
import { backend } from "@/lib/backend";
import { cleanReason } from "../shortline/api";
import { type ViewState } from "../shortline/useView";
import type { TpoResult } from "./viewTypes";

export interface TpoQuery { symbol: string; day?: string; period?: string }

export function useTpo(q: TpoQuery, refreshNonce: number, onBusy?: (busy: boolean) => void): ViewState<TpoResult> {
  const [st, setSt] = useState<ViewState<TpoResult>>({ state: "loading" });
  const seenNonce = useRef(refreshNonce);
  // 拆成原始值再进依赖数组:q 每次渲染都是新对象,直接放进去会每帧重取
  const day = q.day ?? "";
  const period = q.period ?? "";
  useEffect(() => {
    if (!q.symbol) return; // 个股范围还没给代码:页面不挂面板,这里也保持「加载中」不取数
    const refresh = seenNonce.current !== refreshNonce;
    seenNonce.current = refreshNonce;
    const ctl = new AbortController();
    setSt({ state: "loading" });
    onBusy?.(true);
    backend.tpoProfile<TpoResult>({ symbol: q.symbol, day: day || undefined, period: period || undefined, refresh }, ctl.signal)
      .then((data) => { if (!ctl.signal.aborted) setSt({ state: "done", data }); })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setSt({ state: "failed", why: cleanReason(e instanceof Error ? e.message : String(e)) });
      })
      .finally(() => { if (!ctl.signal.aborted) onBusy?.(false); });
    return () => { ctl.abort(); onBusy?.(false); };
    // onBusy 是父组件的 setState,不会变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.symbol, day, period, refreshNonce]);
  return st;
}
/**
 * 静默重读:每隔 ms 悄悄重取一次视图(快照没过期就复用,不打上游),用来跟着盘中读数走。
 * 🔴 可见性门禁是这个 hook 的正事:页面切到别的 tab、最小化、锁屏时停,切回来立刻踢一脚。
 * 盯盘实时动态原来那个裸 setInterval 没有这道门 —— 页面在后台仍每 5 分钟打一次上游。
 * 卸载时 clearInterval + 摘监听,切走分页(组件卸载)就不再打。
 */
import { useEffect, useRef } from "react";

/**
 * @param fn 每次到点做的事(通常是视图的 reload)
 * @param ms 间隔
 * @param opts.visibleOnly 默认 true:页面在后台(document.hidden)不取,切回来补一次
 */
export function useQuietReload(fn: () => void, ms: number, opts: { visibleOnly?: boolean } = {}): void {
  const visibleOnly = opts.visibleOnly ?? true;
  // 到点做的事每次渲染都是新函数;放进 ref,定时器只建一次
  const keep = useRef(fn);
  keep.current = fn;
  useEffect(() => {
    if (typeof document === "undefined" || !(ms > 0)) return;
    const tick = () => { if (!visibleOnly || !document.hidden) keep.current(); };
    const timer = window.setInterval(tick, ms);
    // 切回前台就补一次:后台停的那段时间里读数已经旧了
    const onVisible = () => { if (!document.hidden) keep.current(); };
    if (visibleOnly) document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ms, visibleOnly]);
}
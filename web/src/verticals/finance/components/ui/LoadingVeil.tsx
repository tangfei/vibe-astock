/**
 * 加载中遮罩层(2026-12-12 Simon:页面里很多加载可以加一个遮罩层提示,效果更好)。
 * 重取的时候旧内容留着,上面铺一层半透明遮罩 + 转圈,告诉看的人「正在刷」——
 * 旧数字不闪掉、新数字不悄悄换;取完遮罩自己撤。
 * 🔴 父容器要 relative(ViewSlot 已经给了);show=false 什么都不渲染。
 * 只报「在刷」这件事,不报刷出来的是什么。
 */
import { Loader2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { visibleCenter, type Bounds } from "../../../../core/visibleBounds";

export function LoadingVeil({ show, label = "加载中…" }: { show: boolean; label?: string }) {
  const veil = useRef<HTMLDivElement>(null);
  const [center, setCenter] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!show || !veil.current) return;
    const node = veil.current;
    let frame = 0;
    const update = () => {
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const clips: Bounds[] = [{ left, top, right: left + (viewport?.width ?? window.innerWidth), bottom: top + (viewport?.height ?? window.innerHeight) }];
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const box = parent.getBoundingClientRect();
        const clipX = /auto|scroll|hidden|clip/.test(style.overflowX);
        const clipY = /auto|scroll|hidden|clip/.test(style.overflowY);
        if (clipX || clipY) clips.push({
          left: clipX ? box.left + parent.clientLeft : -Infinity,
          right: clipX ? box.left + parent.clientLeft + parent.clientWidth : Infinity,
          top: clipY ? box.top + parent.clientTop : -Infinity,
          bottom: clipY ? box.top + parent.clientTop + parent.clientHeight : Infinity,
        });
        if (parent === document.fullscreenElement || style.position === "fixed") break;
      }
      const next = visibleCenter(node.getBoundingClientRect(), clips);
      setCenter((previous) => previous?.left === next?.left && previous?.top === next?.top ? previous : next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };
    update();
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    for (let parent: HTMLElement | null = node; parent; parent = parent.parentElement) observer?.observe(parent);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [show]);
  if (!show) return null;
  return (
    <div ref={veil} className="absolute inset-0 z-30 rounded-[inherit] bg-background/60 text-[13px] text-muted-foreground backdrop-blur-[1px]">
      <div role="status" className="absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-2 whitespace-nowrap" style={{ left: center?.left ?? "50%", top: center?.top ?? "50%", visibility: center ? "visible" : "hidden" }}>
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>{label}</span>
      </div>
    </div>
  );
}

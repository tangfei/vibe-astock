/**
 * 加载中遮罩层(2026-12-12 Simon:页面里很多加载可以加一个遮罩层提示,效果更好)。
 * 重取的时候旧内容留着,上面铺一层半透明遮罩 + 转圈,告诉看的人「正在刷」——
 * 旧数字不闪掉、新数字不悄悄换;取完遮罩自己撤。
 * 🔴 父容器要 relative(ViewSlot 已经给了);show=false 什么都不渲染。
 * 只报「在刷」这件事,不报刷出来的是什么。
 */
import { Loader2 } from "lucide-react";

export function LoadingVeil({ show, label = "加载中…" }: { show: boolean; label?: string }) {
  if (!show) return null;
  return (
    <div role="status" className="absolute inset-0 z-30 flex items-center justify-center gap-2 rounded-[inherit] bg-background/60 text-[13px] text-muted-foreground backdrop-blur-[1px]">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
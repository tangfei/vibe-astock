import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface Props {
  children: ReactNode;
  className?: string;
  glow?: boolean;
}

// 保留公共组件名；视觉是方框面板：面板底色 + 1px 线框 + 8px 圆角（index.css .glass）。
export function GlassCard({ children, className, glow }: Props) {
  return (
    <div
      className={cn(
        "glass p-4",
        glow && "glass-glow",
        className,
      )}
    >
      {children}
    </div>
  );
}

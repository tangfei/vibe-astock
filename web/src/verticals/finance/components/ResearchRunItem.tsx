import type { RunListItem, ResearchStatus } from "../lib/backend";
import { Loader2, Play, RotateCcw, Trash2 } from "lucide-react";

export const STATUS: Record<string, string> = {
  complete: "完成", failed: "失败", incomplete: "资料不完整", unvalidated: "未通过校验", stale: "资料过期",
  running: "进行中", cancelled: "已取消", cancelling: "正在取消", finalizing: "归档收尾中", pending: "待跑",
  interrupted: "已中断",
};

export function ResearchRunItem({ run, onOpen, onDelete, onRerun, onResume, resumeStageLabel, deleting, starting }: {
  run: RunListItem; onOpen: (id: string) => void;
  onDelete?: (id: string) => void; deleting?: boolean;
  onRerun?: (id: string) => void;
  onResume?: (id: string) => void;
  resumeStageLabel?: string;
  starting?: boolean;
}) {
  const date = run.started_at ? new Date(run.started_at) : null;
  const validDate = date && Number.isFinite(date.getTime());
  // 🔴 删除许可要**正向确认**:status 必须落在已知终态集合里才给删除按钮。
  // 进行中(running/cancelling/finalizing/pending)、或 status 为 null/未知态都禁删——
  // "无法确认记录已结束"就不让删(后端 deleteRun 另有 manifest/control/进程存活三重核对)。
  // interrupted = 进程记录没了(孤儿),后端放行删除,算终态。
  const TERMINAL = new Set(["complete", "failed", "incomplete", "unvalidated", "stale", "cancelled", "interrupted"]);
  const deletable = TERMINAL.has(run.status ?? "");
  // 重跑要认得标的:这次运行没记下代码就无从再发起
  const rerunnable = !!run.symbol && deletable;
  return (
    <div className="group flex w-full flex-wrap items-center gap-2 rounded-md border-b border-border/30 px-2 py-1.5 last:border-0 hover:bg-muted/30">
      <button type="button" onClick={() => onOpen(run.run_id)} title={`打开这次研究归档 · 运行标识：${run.run_id}`}
        className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-0.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        <span className="font-medium">{run.name ?? "个股"}</span>
        <span className="font-mono text-xs text-muted-foreground">{run.symbol ?? "—"}</span>
        <span className="rounded bg-muted/50 px-2 py-0.5 text-xs">{STATUS[run.status ?? ""] ?? "状态未知"}</span>
        <span className="w-full text-xs text-muted-foreground sm:ml-auto sm:w-auto">
          {validDate ? <>开始 <time dateTime={run.started_at!} title={run.started_at!}>{date.toLocaleString("zh-CN", { hour12: false })}</time></> : "时间未记录"}
        </span>
      </button>
      <div className="flex flex-wrap items-center gap-1.5">
        {onResume && run.resume_stage && deletable && (
          <button type="button" onClick={() => onResume(run.run_id)} disabled={starting}
            className="inline-flex items-center gap-1 rounded-md border border-primary/40 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/[0.06] disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            title={resumeStageLabel ? `从「${resumeStageLabel}」阶段继续` : "从第一个未完成阶段继续"}>
            <Play className="h-3.5 w-3.5" />继续研究
          </button>
        )}
        {onRerun && rerunnable && (
          <button type="button" onClick={() => onRerun(run.run_id)} disabled={starting}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.06] hover:text-primary disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            title="重新取数并从第一阶段开始，保留原归档">
            <RotateCcw className="h-3.5 w-3.5" />全部重跑
          </button>
        )}
        <button type="button" onClick={() => onOpen(run.run_id)}
          className="rounded-md border border-border px-2.5 py-1 text-xs font-medium transition-colors hover:border-primary/40 hover:bg-primary/[0.06] hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
          打开
        </button>
        {onDelete && (
          <button type="button" onClick={() => onDelete(run.run_id)} disabled={!deletable || deleting}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors enabled:hover:border-destructive/40 enabled:hover:bg-destructive/[0.06] enabled:hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            title={deletable ? "删除这次研究归档(不可恢复)" : "该研究未确认结束,不能删"} aria-label="删除">
            {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}删除
          </button>
        )}
      </div>
    </div>
  );
}

export function ResearchFailureNotice({ failure }: { failure: NonNullable<ResearchStatus["failure"]> }) {
  return <div role="status" className="mt-3 rounded-md border border-border bg-muted/30 p-3 text-sm">
    <p className="font-medium">{failure.message}</p>
    <p className="mt-1 text-muted-foreground">{failure.action}</p>
    <p className="mt-1 text-xs text-muted-foreground">已保存的资料留在本次归档。归档中有可用断点时，可继续研究。</p>
    <a href="/settings" className="mt-2 inline-block text-primary underline underline-offset-4">检查 AI 接入设置</a>
  </div>;
}

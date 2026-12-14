/**
 * 把 Core 的 AI 入口接到这个垂类上 —— **只提供"行业知道、Core 不知道"的那部分**：
 * 怎么连后端、免责声明怎么说、回答下面挂什么按钮、没配模型时往哪儿引导。
 *
 * 🔴 Core 那边一个行业词都不许有（前端边界棘轮会红），所以文案在这儿而不是那儿。
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Maximize2, Minimize2, Settings, Sparkles, Trash2 } from "lucide-react";

import { AiConsole } from "../../../../core/ai/AiConsole";
import { AiDock } from "../../../../core/ai/AiDock";
import { AiComposer, AiMessages } from "../../../../core/ai/AiMessages";
import { useAiChat } from "../../../../core/ai/useAiChat";
import { backend } from "@/lib/backend";
import { askConfirm } from "./ConfirmDialog";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { SaveNoteButton } from "@/components/ui/SaveNoteButton";
import { QuickAiConnect } from "@/components/ui/QuickAiConnect";
import { ReportAnswer } from "../ReportAnswer";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { maskPrivateText } from "@/lib/privacy";
import { sourcesMarkdown } from "@/lib/chatSources";
import { cn } from "@/lib/utils";

const renderReply = (reply: string) => <ReportAnswer content={reply} />;

/** 隐私模式开着时，对话里自己的金额和股数显示成 ••••（发给 AI 的仍是原文） */
function usePrivateDisplay() {
  const { on } = usePrivacyMode();
  return on ? maskPrivateText : undefined;
}

/** 发一轮对话 —— 两个入口共用同一条通道 */
async function sendTurn({ message, session, signal }: { message: string; session: string; signal: AbortSignal }) {
  const r = await backend.chat(message, session, signal);
  const confirmations: string[] = [];
  for (const task of r.pending_research ?? []) {
    if (signal.aborted) break;
    if (!(await askConfirm({ title: "启动研究", message: `启动 ${task.company_name || task.symbol}（${task.symbol}）的${task.endpoints === "full" ? "完整" : "核心"}研究？\n这会使用当前所选 AI 的额度，在后台运行。`, confirmLabel: "启动研究" }))) {
      confirmations.push("研究尚未启动（已取消确认）。");
      continue;
    }
    try {
      const started = await backend.confirmChatResearch(task.id, signal);
      confirmations.push(`研究已启动，任务编号：${started.run_id}。可直接在这里询问进度，也可在研究页查看。`);
    } catch {
      confirmations.push("未能确认研究启动结果，请先在研究页核对任务列表，避免重复启动。");
    }
  }
  // 回答下面列「本轮来源」:查了哪些数据(哪个来源、什么时候取的)、读了哪些网页和资料,一条没查也要说
  const activity = sourcesMarkdown(r)
    + (confirmations.length ? `\n\n${confirmations.join("\n\n")}` : "");
  // 触发产出红线被删掉的行要**说出来**：不说的话，用户看到的是一段被悄悄剪过的回答
  return r.redacted
    ? `${r.reply}\n\n⚠️ 有 ${r.redacted} 行触发产出红线被移除（不给操作建议）。${activity}`
    : r.reply + activity;
}

const setupLink = () => (
  <Link
    to="/settings"
    className="flex items-center justify-center gap-2 rounded-lg bg-primary/15 px-3 py-2 text-sm font-medium text-primary hover:bg-primary/25"
  >
    <Settings className="h-4 w-4" /> 为 Agent 选择模型
  </Link>
);

const replyActions = (reply: string, question: string) => (
  <div className="mt-1.5">
    <SaveNoteButton kind="问 Agent" title={`问 Agent · ${question.slice(0, 24) || "对话"}`} content={reply} />
  </div>
);

const HOME_SUGGESTIONS = [
  "今天市场有哪些值得关注的变化？请查最新数据并注明时间。",
  "帮我研究一家公司的基本面、估值和主要风险。",
  "AI 算力产业链最近有哪些新变化？请附来源。",
  "分析一份研报时，哪些结论最需要核对证据？",
];
const HOME_DRAFT_KEY = "vr-home-agent-draft";

function readHomeDraft() {
  try { return sessionStorage.getItem(HOME_DRAFT_KEY) ?? ""; }
  catch { return ""; }
}

/** 独立研究页接续此前主对话的会话历史。 */
export function FinanceResearchAgent() {
  const runtime = useAiRuntime();
  const configured = runtime.status === "ok";
  const chat = useAiChat("home-agent", sendTurn);
  const displayText = usePrivateDisplay();
  const [draft, setDraft] = useState(readHomeDraft);
  const [setupOpen, setSetupOpen] = useState(!configured);
  const surface = useRef<HTMLElement>(null);
  const [full, setFull] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setSetupOpen(!configured); }, [configured]);
  useEffect(() => {
    try {
      if (draft) sessionStorage.setItem(HOME_DRAFT_KEY, draft);
      else sessionStorage.removeItem(HOME_DRAFT_KEY);
    } catch { /* The composer still works when storage is unavailable. */ }
  }, [draft]);
  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === surface.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  const toggleSize = async () => {
    const node = surface.current;
    if (!node) return;
    if (document.fullscreenElement === node) {
      await document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (expanded) { setExpanded(false); return; }
    if (node.requestFullscreen) {
      try { await node.requestFullscreen(); return; } catch { /* Embedded and mobile browsers can deny fullscreen. */ }
    }
    setExpanded(true);
    node.scrollIntoView({ block: "start" });
  };

  return (
    <section
      id="home-agent"
      data-home-agent
      ref={surface}
      className={cn("ai-surface flex min-h-[390px] flex-col overflow-hidden",
        full ? "h-dvh max-h-none rounded-none bg-background" : expanded ? "h-[calc(100dvh-2rem)]" : "h-[calc(100dvh-9rem)]")}
    >
      <div className="ai-surface-header flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="rounded-lg bg-primary/10 p-2 text-primary">
            <Sparkles className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="font-bold">今天，想研究什么？</h2>
            <p className="text-[11px] leading-5 text-muted-foreground">查数据、找证据、梳理思路</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
        <button type="button" title={full || expanded ? "还原研究面板" : "放大研究面板"} aria-label={full || expanded ? "还原研究面板" : "放大研究面板"}
          onClick={() => void toggleSize()} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground">
          {full || expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          <span className="hidden sm:inline">{full || expanded ? "还原" : "放大"}</span>
        </button>
        {chat.msgs.length > 0 && (
          <button
            onClick={chat.clear}
            title="新对话"
            aria-label="新对话"
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <Trash2 className="h-3.5 w-3.5" /> 清空
          </button>
        )}
        </div>
      </div>

      <p className="shrink-0 px-5 pt-4 text-xs leading-5 text-muted-foreground">直接说要研究什么。AI 会按需要联网搜索、取数、计算，并跟进研究任务。</p>
      {!configured && <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-3 text-xs text-muted-foreground"><span>接入一次，以后打开就能聊。</span><button onClick={() => setSetupOpen(true)} className="rounded-lg border border-primary/30 px-3 py-2 text-primary hover:bg-primary/10">请接入AI</button></div>}
      <AiMessages
        msgs={chat.msgs}
        loading={chat.loading}
        err={chat.err}
        info={chat.info}
        renderReply={renderReply}
        suggestions={HOME_SUGGESTIONS}
        suggestionStyle="tasks"
        onPick={(text) => { setDraft(text); surface.current?.querySelector("textarea")?.focus(); }}
        renderReplyActions={replyActions}
        displayText={displayText}
        className="px-5 py-4"
      />
      <AiComposer
        placeholder="说说要查什么、研究什么…（Shift+Enter 换行）"
        disabled={chat.loading || !configured}
        onStop={chat.loading ? chat.abort : undefined}
        onSend={(text) => void chat.submit(text)}
        value={draft}
        onValueChange={setDraft}
        highlighted
      />
      {!configured && setupOpen && <QuickAiConnect storageStatus={runtime.status} onDismiss={() => setSetupOpen(false)} />}
    </section>
  );
}

/** 底部控制台：一条长期对话，跟着你翻页一起走 */
export function FinanceAiConsole({ open, onClose }: { open: boolean; onClose: () => void }) {
  const runtime = useAiRuntime();
  const displayText = usePrivateDisplay();
  return (
    <AiConsole
      open={open}
      onClose={onClose}
      configured={runtime.status === "ok"}
      copy={{
        title: "研究助手",
        runtime: "用你接入的 AI",
        placeholder: "问点什么…（Shift+Enter 换行）",
        notice: "直接交代任务：AI 可联网搜索、读取网页、取数、计算并查询研究记录。回答附实际工具记录，不构成投资建议。",
        suggestions: ["帮我理一下最近在关注什么", "我该补哪些功课", "解释一下这个产品能干什么"],
      }}
      send={sendTurn}
      renderReplyActions={replyActions}
      renderReply={renderReply}
      renderSetup={setupLink}
      displayText={displayText}
    />
  );
}

export function FinanceAiDock() {
  const runtime = useAiRuntime();
  const displayText = usePrivateDisplay();
  return (
    <AiDock
      configured={runtime.status === "ok"}
      copy={{
        trigger: "问 Agent",
        panel: "研究助手",
        runtime: "用你接入的 AI",
        placeholder: "就这一页的内容问点什么…",
        notice: "AI 可结合当前页面联网搜索、读取网页、获取数据和运行分析工具；会显示实际调用记录。不构成投资建议。",
      }}
      send={sendTurn}
      renderReplyActions={replyActions}
      renderReply={renderReply}
      renderSetup={setupLink}
      displayText={displayText}
    />
  );
}

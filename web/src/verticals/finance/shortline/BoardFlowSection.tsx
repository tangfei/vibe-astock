/**
 * 盯盘 · 资金流向 / 行业资金流一段:今日榜流入前十 / 流出前十,和它的快照时效。
 * 整段住在「资金流向」分页的板块子视图里(原来挂在实时动态那一段,搬走了 —— 那边不再取这份数)。
 * 🔴 时效接线是这个段的正事:段头写快照时刻(北京时间)· 已过的分钟数 · 这次是复用快照还是现取,
 * 源自带的分钟级延迟与 15 分钟复用上限写在声明里 —— 拿旧数据不说是旧的等于骗人。
 * 只读板块级资金流(和持仓、自选无关),AI 页面上下文也只给这层事实;缺的记「缺」不填 0。
 */
import { ArrowLeftRight, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Section } from "./FactsPanels";
import { plain, pctColor, safeArray, signed, yi } from "./format";
import type { ViewState } from "./useView";
import type { BoardFlowResult, BoardFlowRow } from "./viewTypes";
import { GapsAndSource } from "./ViewBits";

/** 静默重读间隔:不带 refresh 重读一次(15 分钟内的快照直接复用,不打上游);资金流向分页用,页面在后台就停 */
export const FLOW_RELOAD_MS = 5 * 60_000;

/** 段头的小刷新按钮:资金流各段、云图共用一个形状;取数中(disabled)点不动,免得连打上游 */
export function RefreshButton({ onRefresh, label, disabled }: { onRefresh: () => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" onClick={onRefresh} disabled={disabled}
      className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50">
      <RefreshCw className="h-3 w-3" />{label}
    </button>
  );
}

function FlowTable({ rows, label }: { rows: BoardFlowRow[]; label: string }) {
  if (!rows.length) return <p className="text-[13px] text-muted-foreground">这一头没读到。</p>;
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-left text-[12px] tabular-nums">
        <thead className="text-[11px] text-muted-foreground">
          <tr>
            <th className="px-2 py-1 font-medium">#</th>
            <th className="px-2 py-1 font-medium">板块</th>
            <th className="px-2 py-1 text-right font-medium">主力净额</th>
            <th className="px-2 py-1 text-right font-medium">净占比</th>
            <th className="px-2 py-1 text-right font-medium">板块涨跌</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.code} className="border-t border-border/40">
              <td className="px-2 py-1 font-mono text-muted-foreground">{r.rank}</td>
              <td className="whitespace-nowrap px-2 py-1 font-medium">{r.name || r.code} <span className="font-mono text-[10px] font-normal text-muted-foreground">{r.code}</span></td>
              <td className={cn("px-2 py-1 text-right font-mono font-semibold", pctColor(r.main_net))}>{yi(r.main_net)}</td>
              <td className={cn("px-2 py-1 text-right font-mono", pctColor(r.main_pct))}>{signed(r.main_pct)}</td>
              <td className={cn("px-2 py-1 text-right font-mono", pctColor(r.change_pct))}>{signed(r.change_pct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 快照时效一行:时刻是测出来的,复用还是现取照实说。
 * `reuse` 写的是「多久以内复用」—— 板块资金流是 15 分钟,个股资金流是 5 分钟,云图是 60 秒,照实说别混。
 */
export function snapshotLine(snap: BoardFlowResult["snapshot"], reuse = "复用 15 分钟内快照"): string {
  if (!snap.clock) return "快照时刻没读到";
  const age = snap.age_minutes !== null ? `已过 ${snap.age_minutes} 分钟` : "过了几分钟没算出";
  return `快照 北京时间 ${snap.clock} · ${age} · ${snap.cached ? reuse : "现取"}`;
}

/**
 * AI 页面上下文用:只给板块级事实(快照时效、流入流出前五、口径、时效声明、缺口)。
 * 和持仓、自选无关 —— 资金流榜本来就是全行业的读数。
 */
export function boardFlowLine(r: BoardFlowResult | null): string | null {
  if (!r) return null;
  const snap = snapshotLine(r.snapshot);
  if (!r.available) return `行业资金流今日榜没取到:${r.reason ?? "原因不明"}(${snap})。`;
  const fmt = (x: BoardFlowRow, i: number) => `${i + 1}.${x.name || x.code} 主力净额 ${yi(x.main_net)}(净占比 ${signed(x.main_pct)},板块 ${signed(x.change_pct)})`;
  const ins = safeArray<BoardFlowRow>(r.top_in).slice(0, 5);
  const outs = safeArray<BoardFlowRow>(r.top_out).slice(0, 5);
  const out = [`行业资金流今日榜(${snap}):${plain(r.summary)}`];
  if (ins.length) out.push("流入前五:" + ins.map((x, i) => fmt(x, i)).join(";"));
  if (outs.length) out.push("流出前五:" + outs.map((x, i) => fmt(x, i)).join(";"));
  out.push(`口径:${plain(r.note)}`);
  out.push(`时效:${plain(r.timeliness)}`);
  const gaps = safeArray<string>(r.gaps);
  if (gaps.length) out.push(`缺口:${gaps.join(";")}`);
  return out.join("\n");
}

export function BoardFlowSection({ st, onRefresh }: { st: ViewState<BoardFlowResult>; onRefresh: () => void }) {
  const hint = "东财行业板块今日榜:主力净额流入 / 流出各前十。板块级读数,和持仓、自选无关。";
  if (st.state === "loading") {
    return (
      <Section icon={ArrowLeftRight} title="行业资金流(今日榜)" hint={hint}>
        <p role="status" className="text-[13px] text-muted-foreground">资金流快照加载中…</p>
      </Section>
    );
  }
  if (st.state === "failed") {
    return (
      <Section icon={ArrowLeftRight} title="行业资金流(今日榜)" hint={hint}>
        <p role="status" className="text-[13px] text-muted-foreground">这次没取到:{st.why || "原因不明"}。不代表没有,点刷新重试。</p>
        <div className="mt-2"><RefreshButton onRefresh={onRefresh} label="重试" /></div>
      </Section>
    );
  }
  const r = st.data;
  return (
    <Section icon={ArrowLeftRight} title="行业资金流(今日榜)" hint={hint} caliber={plain(r.note)}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
        <span className="text-muted-foreground">{snapshotLine(r.snapshot)}</span>
        <RefreshButton onRefresh={onRefresh} label="刷新" />
      </div>
      {st.stale !== undefined && (
        <p role="status" className="mb-2 text-xs text-warning">最近一次刷新没取到:{st.stale || "原因不明"}。下面是上一次取到的内容。</p>
      )}
      {!r.available ? (
        <p className="text-[13px] text-muted-foreground">这一项没算出来:{plain(r.reason) || "原因不明"}。</p>
      ) : (
        <>
          <p className="mb-2 text-[12px] leading-relaxed text-muted-foreground"><b className="text-foreground">{plain(r.summary)}</b></p>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">流入前十(主力净额最大)</div>
              <FlowTable rows={safeArray<BoardFlowRow>(r.top_in)} label="行业资金流流入前十" />
            </div>
            <div>
              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">流出前十(主力净额最小)</div>
              <FlowTable rows={safeArray<BoardFlowRow>(r.top_out)} label="行业资金流流出前十" />
            </div>
          </div>
        </>
      )}
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{plain(r.timeliness)}</p>
      <div className="mt-1"><GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} /></div>
    </Section>
  );
}
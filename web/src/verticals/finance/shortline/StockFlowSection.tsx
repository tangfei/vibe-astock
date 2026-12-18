/**
 * 盯盘 · 资金流向 / 个股资金流一段:主力净额流入前十 / 流出前十,和它的快照时效。
 * 🔴 时效接线照板块资金流那一段:段头写快照时刻(北京时间)· 已过的分钟数 · 复用还是现取。
 * 主力净额 = 超大单 + 大单净流入(元),东财盘中口径;没读到主力净额的票不进榜(记「缺」,不填 0)。
 * 停牌 / 没取到行情的票涨跌幅是 null,打「无报价」标,不染成平盘;行业没读到的打「缺行业」标。
 * 描述已发生的读数,不是预测、不是推荐。
 */
import { ArrowLeftRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Section } from "./FactsPanels";
import { RefreshButton, snapshotLine } from "./BoardFlowSection";
import { finite, pctColor, plain, safeArray, signed, yi } from "./format";
import type { ViewState } from "./useView";
import type { StockFlowResult, StockFlowRow } from "./viewTypes";
import { GapsAndSource } from "./ViewBits";

/** 主力净额榜的口径:和板块资金流同源(东财),但分母是个股,不是板块 */
export const STOCK_FLOW_CALIBER =
  "主力净额 = 超大单 + 大单净流入(元),东财盘中口径;净占比 = 主力净额 ÷ 成交额。\n" +
  "榜按主力净额排,流入 / 流出各前十;主力净额没读到的票不进榜(记「缺」,不填 0)。\n" +
  "行业是东财自有分类(f100,申万式二 / 三级),和「行业资金流」那一段同源;\n" +
  "涨跌幅停牌 / 无报价时是「没取到」,不当 0;ETF、可转债不在榜里(只覆盖沪深京 A 股)。\n" +
  "描述已发生的读数,不是预测、不是推荐。";

function Badge({ text, title }: { text: string; title: string }) {
  return <span className="ml-1 rounded bg-muted px-1 py-0.5 text-[10px] font-normal text-muted-foreground" title={title}>{text}</span>;
}

function StockFlowTable({ rows, label, onPick }: { rows: StockFlowRow[]; label: string; onPick?: (code: string) => void }) {
  if (!rows.length) return <p className="text-[13px] text-muted-foreground">这一头没读到。</p>;
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full min-w-[560px] text-left text-[12px] tabular-nums">
        <thead className="text-[11px] text-muted-foreground">
          <tr>
            <th className="px-2 py-1 font-medium">#</th>
            <th className="px-2 py-1 font-medium">名称</th>
            <th className="px-2 py-1 font-medium">行业</th>
            <th className="px-2 py-1 text-right font-medium">主力净额</th>
            <th className="px-2 py-1 text-right font-medium">净占比</th>
            <th className="px-2 py-1 text-right font-medium">涨跌幅</th>
            <th className="px-2 py-1 text-right font-medium">成交额</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.rank}-${r.code}`} className="border-t border-border/40">
              <td className="px-2 py-1 font-mono text-muted-foreground">{r.rank}</td>
              <td className="whitespace-nowrap px-2 py-1 font-medium">
                {/* 给了速览入口(onPick)名称就是按钮 —— 打开跨榜单个股抽屉,只看公开行情与披露;没给就保持纯文本 */}
                {onPick ? (
                  <button type="button" onClick={() => onPick(r.code)} title="打开个股速览(公开行情与公司档案)"
                    aria-label={`速览 ${r.name || r.code}(${r.code})`} className="hover:text-primary hover:underline">
                    {r.name || r.code} <span className="font-mono text-[10px] font-normal text-muted-foreground">{r.code}</span>
                  </button>
                ) : (
                  <>{r.name || r.code} <span className="font-mono text-[10px] font-normal text-muted-foreground">{r.code}</span></>
                )}
                {finite(r.change_pct) === null && <Badge text="无报价" title="停牌或这一轮没取到行情:涨跌幅记「缺」,不当 0" />}
              </td>
              <td className="whitespace-nowrap px-2 py-1 text-muted-foreground">
                {r.industry || <Badge text="缺行业" title="东财行业名(f100)这一轮没读到" />}
              </td>
              <td className={cn("px-2 py-1 text-right font-mono font-semibold", pctColor(r.main_net))}>{yi(r.main_net)}</td>
              <td className={cn("px-2 py-1 text-right font-mono", pctColor(r.main_pct))}>{signed(r.main_pct)}</td>
              <td className={cn("px-2 py-1 text-right font-mono", pctColor(r.change_pct))}>{signed(r.change_pct)}</td>
              <td className="px-2 py-1 text-right font-mono text-muted-foreground">{yi(r.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * AI 页面上下文用:只给个股级事实(快照时效、流入流出前五、口径、时效声明、缺口)。
 * 全市场口径,和持仓、自选无关;缺口逐条给,不让 AI 当全量。
 */
export function stockFlowLine(r: StockFlowResult | null): string | null {
  if (!r) return null;
  const snap = snapshotLine(r.snapshot, "复用 5 分钟内快照");
  if (!r.available) return `个股资金流榜没取到:${r.reason ?? "原因不明"}(${snap})。`;
  const fmt = (x: StockFlowRow, i: number) =>
    `${i + 1}.${x.name || x.code}(${x.code}) 主力净额 ${yi(x.main_net)}(净占比 ${signed(x.main_pct)},当日 ${signed(x.change_pct)}${x.industry ? ` · ${x.industry}` : " · 行业没读到"}${finite(x.change_pct) === null ? " · 无报价" : ""})`;
  const ins = safeArray<StockFlowRow>(r.top_in).slice(0, 5);
  const outs = safeArray<StockFlowRow>(r.top_out).slice(0, 5);
  const out = [`个股资金流榜(${snap}):${plain(r.summary)}`];
  if (ins.length) out.push("流入前五:" + ins.map(fmt).join(";"));
  if (outs.length) out.push("流出前五:" + outs.map(fmt).join(";"));
  out.push(`覆盖:流入榜读到 ${r.listed_in} 只,流出榜读到 ${r.listed_out} 只`);
  out.push(`口径:${plain(r.note)}`);
  out.push(`时效:${plain(r.timeliness)}`);
  const gaps = safeArray<string>(r.gaps);
  if (gaps.length) out.push(`缺口:${gaps.join(";")}`);
  return out.join("\n");
}

export function StockFlowSection({ st, onRefresh, onPick }: { st: ViewState<StockFlowResult>; onRefresh: () => void; /** 点名称开个股速览抽屉(跨榜单抽屉,只看公开行情与披露);不给就保持纯文本 */ onPick?: (code: string) => void }) {
  const title = "个股资金流(主力净额榜)";
  const hint = "东财个股主力净额榜:流入 / 流出各前十。全市场口径,和持仓、自选无关;ETF 不在榜里。";
  if (st.state === "loading") {
    return (
      <Section icon={ArrowLeftRight} title={title} hint={hint}>
        <p role="status" className="text-[13px] text-muted-foreground">个股资金流快照加载中…</p>
      </Section>
    );
  }
  if (st.state === "failed") {
    return (
      <Section icon={ArrowLeftRight} title={title} hint={hint}>
        <p role="status" className="text-[13px] text-muted-foreground">这次没取到:{st.why || "原因不明"}。不代表没有,点刷新重试。</p>
        <div className="mt-2"><RefreshButton onRefresh={onRefresh} label="重试" /></div>
      </Section>
    );
  }
  const r = st.data;
  return (
    <Section icon={ArrowLeftRight} title={title} hint={hint} caliber={plain(r.note) || STOCK_FLOW_CALIBER}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
        <span className="text-muted-foreground">{snapshotLine(r.snapshot, "复用 5 分钟内快照")}</span>
        <RefreshButton onRefresh={onRefresh} label="刷新" />
      </div>
      {st.stale !== undefined && (
        <p role="status" className="mb-2 text-xs text-warning">最近一次刷新没取到:{st.stale || "原因不明"}。下面是上一次取到的内容。</p>
      )}
      {!r.available ? (
        <p className="text-[13px] text-muted-foreground">这一项没算出来:{plain(r.reason) || "原因不明"}。缺口写在下面;只缺一头时另一头照旧显示。</p>
      ) : (
        <>
          <p className="mb-2 text-[12px] leading-relaxed text-muted-foreground">
            <b className="text-foreground">{plain(r.summary)}</b>
            <span className="ml-1">流入榜读到 {r.listed_in} 只 · 流出榜读到 {r.listed_out} 只</span>
          </p>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">流入前十(主力净额最大)</div>
              <StockFlowTable rows={safeArray<StockFlowRow>(r.top_in)} label="个股资金流流入前十" onPick={onPick} />
            </div>
            <div>
              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">流出前十(主力净额最小)</div>
              <StockFlowTable rows={safeArray<StockFlowRow>(r.top_out)} label="个股资金流流出前十" onPick={onPick} />
            </div>
          </div>
        </>
      )}
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{plain(r.timeliness)}</p>
      <details className="mt-1 text-[11px] text-muted-foreground">
        <summary className="cursor-pointer hover:text-foreground">口径与纪律(主力净额怎么算、谁不在榜里)</summary>
        <p className="mt-1 whitespace-pre-line leading-relaxed">{STOCK_FLOW_CALIBER}</p>
      </details>
      <div className="mt-1"><GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} /></div>
    </Section>
  );
}
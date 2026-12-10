/**
 * 情绪复盘 · 板块热度:一天里钱和情绪集中在哪些行业 —— 四个已有读数的组合排名。
 * 热度 = 涨停只数 / 行业涨跌 / 主力净流入 / 封板质量(1 − 炸板率)的名次加权分;缺的维度按其余权重归一,逐行标注,不填 0。
 * 行业对比与资金流今日榜是实时榜(只有当天口径,资金流页面自带分钟级延迟);历史日期只按涨停结构算。
 * 描述已发生的读数,不是预测、不是推荐。
 */
import { Activity, Thermometer } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAiPage } from "../../../core/ai/pageContext";
import { Section } from "./FactsPanels";
import { DOWN_TEXT, UP_TEXT, hhmm, pctColor, plain, rate, safeArray, signed, yi } from "./format";
import { useShortlineView } from "./useView";
import type { RotationTopic, SectorHeatResult, SectorHeatRow } from "./viewTypes";
import { GapsAndSource, ViewSlot } from "./ViewBits";
import type { ViewTabProps } from "./WeeklyTab";

/** 页面最多画多少行(完整榜在后端结果里,页面不无限拉长) */
const SHOW = 20;

const netColor = (v: number | null): string => (v === null ? "text-muted-foreground" : v > 0 ? UP_TEXT : v < 0 ? DOWN_TEXT : "text-muted-foreground");
const pctOf = (w: number | undefined) => `${Math.round((w ?? 0) * 100)}%`;

function HeatTable({ rows }: { rows: SectorHeatRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[620px] text-[12px] tabular-nums">
        <thead>
          <tr className="border-b border-border/60 text-[11px] text-muted-foreground">
            <th className="py-1.5 pr-2 text-left font-medium">#</th>
            <th className="px-2 py-1.5 text-left font-medium">行业</th>
            <th className="px-2 py-1.5 text-right font-medium">热度</th>
            <th className="px-2 py-1.5 text-right font-medium">涨停</th>
            <th className="px-2 py-1.5 text-right font-medium">最高板</th>
            <th className="px-2 py-1.5 text-right font-medium">炸板率</th>
            <th className="px-2 py-1.5 text-right font-medium">首封</th>
            <th className="px-2 py-1.5 text-right font-medium">行业涨跌</th>
            <th className="px-2 py-1.5 text-right font-medium">涨:跌</th>
            <th className="px-2 py-1.5 text-right font-medium">主力净额</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.sector} className="border-b border-border/40 last:border-0">
              <td className="py-1.5 pr-2 text-muted-foreground">{i + 1}</td>
              <td className="px-2 py-1.5 font-medium">
                {r.sector}
                {r.missing.length > 0 && (
                  <span className="ml-1 rounded bg-warning/15 px-1 py-0.5 text-[10px] font-normal text-warning"
                    title={`${r.row_note || "有维度缺数"}\n热度维度:${r.used.join("、") || "—"}`}>缺</span>
                )}
              </td>
              <td className="px-2 py-1.5 text-right font-semibold" title={r.row_note || `热度维度:${r.used.join("、") || "—"}`}>{r.heat === null ? "—" : r.heat.toFixed(1)}</td>
              <td className="px-2 py-1.5 text-right">{r.limit_up ?? "—"}</td>
              <td className="px-2 py-1.5 text-right">{r.highest ?? "—"}</td>
              <td className="px-2 py-1.5 text-right">{rate(r.broken_rate)}</td>
              <td className="px-2 py-1.5 text-right text-muted-foreground">{hhmm(r.first_seal)}</td>
              <td className={cn("px-2 py-1.5 text-right", pctColor(r.change_pct))}>{signed(r.change_pct)}</td>
              <td className="px-2 py-1.5 text-right text-muted-foreground">{r.up_count === null || r.down_count === null ? "—" : `${r.up_count}:${r.down_count}`}</td>
              <td className={cn("px-2 py-1.5 text-right", netColor(r.main_net))}>{r.main_net === null ? "—" : yi(r.main_net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RotationList({ r }: { r: SectorHeatResult }) {
  const rot = r.rotation;
  const topics = safeArray<RotationTopic>(rot?.topics);
  return (
    <Section icon={Activity} title={`主线题材(近 ${rot?.dates?.length || 5} 个交易日)`}
      hint="题材 = 涨停原因拆出的标签(和题材轮动同一套分组),和行业是两套口径 —— 单独列,不并进行业表。"
      caliber="连续天数 = 窗口内题材出现在涨停池的天数;进前三天数 = 当天按涨停只数排进前三的天数。某天没取到按缺数处理,不当 0。"
      available={rot?.available ?? false} reason={rot?.reason ?? undefined}>
      {topics.length === 0 ? <p className="text-[13px] text-muted-foreground">窗口内没有可列的题材。</p> : (
        <ul className="space-y-1">
          {topics.map((t) => (
            <li key={t.tag} className="flex flex-wrap items-center gap-2 text-[12px]">
              <b className="min-w-0">{t.tag}</b>
              {t.status && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t.status}</span>}
              <span className="text-[11px] text-muted-foreground">连续 {t.active_days ?? "—"} 天 · 进前三 {t.top3_days ?? "—"} 天 · 最新一天 {t.latest ?? "—"} 只</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** AI 页面上下文:榜、口径、时效、缺口都给全,AI 只解读不造数 */
export function sectorHeatSummary(r: SectorHeatResult): string {
  const out = [`板块热度:${r.date}。${plain(r.summary)}`, `口径:${plain(r.note)}`, `时效:${plain(r.timeliness)}`];
  const rows = safeArray<SectorHeatRow>(r.rows).filter((x) => x.heat !== null).slice(0, 10);
  if (rows.length) out.push("热度榜(前十):" + rows.map((x, i) =>
    `${i + 1}.${x.sector} 热度 ${x.heat}(涨停 ${x.limit_up ?? "—"} 只、最高板 ${x.highest ?? "—"}、炸板率 ${rate(x.broken_rate)}、行业 ${signed(x.change_pct)}、主力净额 ${yi(x.main_net)}${x.row_note ? `,${x.row_note}` : ""})`).join(";"));
  const topics = safeArray<RotationTopic>(r.rotation?.topics);
  if (topics.length) out.push(`主线题材:${topics.map((t) => `${t.tag} ${t.status || `(连续 ${t.active_days ?? "—"} 天)`}(进前三 ${t.top3_days ?? "—"} 天)`).join(";")}`);
  if (!r.available) out.push(`整榜没算出来:${r.reason ?? "原因不明"}`);
  const gaps = safeArray<string>(r.gaps);
  if (gaps.length) out.push(`缺口:${gaps.join(";")}`);
  return out.join("\n");
}

export function SectorHeatView({ r }: { r: SectorHeatResult }) {
  const rows = safeArray<SectorHeatRow>(r.rows);
  const shown = rows.slice(0, SHOW);
  const w = r.weights;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
        <p><b className="text-foreground">{plain(r.summary)}</b></p>
        <p className="mt-0.5">{plain(r.note)}</p>
        <p className="mt-0.5 text-[11px]">{plain(r.timeliness)}</p>
      </div>
      <Section icon={Thermometer} title="行业热度榜"
        hint="涨停结构 × 行业实时对比 × 资金流今日榜的组合名次分。榜的单位 = 有涨停的行业 ∪ 行业涨跌前 10 ∪ 主力净流入前 10(并集去重)。"
        caliber={`热度 = 涨停只数(${pctOf(w.limit_up)})、行业涨跌(${pctOf(w.board_change)})、主力净流入(${pctOf(w.main_net)})、封板质量 = 1 − 炸板率(${pctOf(w.seal)})四个维度的名次加权分,乘 100,越高越热。\n并列同名次;某行业缺某个维度就按其余维度的权重归一(行内标「缺」),不填 0。\n热度描述已发生的读数,不是预测、不是推荐。`}
        available={r.available} reason={r.reason ?? undefined}>
        {shown.length === 0 ? <p className="text-[13px] text-muted-foreground">没有可排名的行业(各源缺口见下方)。</p> : (
          <>
            <HeatTable rows={shown} />
            {rows.length > SHOW && <p className="mt-1 text-[11px] text-muted-foreground">共 {rows.length} 个行业,列热度前 {SHOW};完整榜在接口结果里。</p>}
          </>
        )}
      </Section>
      <RotationList r={r} />
      <GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} />
    </div>
  );
}

export function SectorHeatTab({ day, refreshNonce, onBusy }: ViewTabProps) {
  const [st] = useShortlineView<SectorHeatResult>("shortline_sector_heat", day, undefined, refreshNonce, onBusy);
  const r = st.state === "done" ? st.data : null;
  useAiPage(r ? {
    key: `shortline:sector-heat:${day}`,
    title: `板块热度 ${day}`,
    context: sectorHeatSummary(r),
    suggestions: [
      "今天哪些行业最热,热度主要由哪几个读数组成",
      "行业涨但涨停少、或涨停多但主力净流出的行业,这种组合是什么已发生的现象",
      "近 5 天的主线题材和今天的热度榜是不是同一批",
    ],
  } : null);
  return (
    <ViewSlot st={st} label="板块热度">{(d) => <SectorHeatView r={d} />}</ViewSlot>
  );
}
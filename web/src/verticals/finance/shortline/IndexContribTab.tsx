/**
 * 情绪复盘 · 指数贡献:把指数的涨跌拆到个股头上(贡献点 = 权重 × 当日涨跌幅),再看失真(指数 vs 成分等权)。
 * 权重是官网月度收盘口径文件,行情是实时的 —— 贡献点是近似分解,口径写明;失真差得远说明涨跌集中在权重股。
 * 当下 / 收盘口径的读数,不随复盘日期变。拆的是已发生的涨跌,不是排序推荐。
 */
import { useState } from "react";
import { Gauge, TrendingDown, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAiPage } from "../../../core/ai/pageContext";
import { Section } from "./FactsPanels";
import { pctColor, plain, rate, safeArray, signed } from "./format";
import { useShortlineView } from "./useView";
import type { IndexContribResult, IndexContribRow } from "./viewTypes";
import { GapsAndSource, ViewSlot } from "./ViewBits";
import type { ViewTabProps } from "./WeeklyTab";

const pp = (v: number | null | undefined): string => (typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(2)}` : "—");
const pct = (v: number | null | undefined): string => (typeof v === "number" && Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(2)}%` : "—");

function Stat({ label, value, className, sub }: { label: string; value: string; className?: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 font-mono text-lg font-semibold tabular-nums", className)}>{value}</p>
      {sub && <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{sub}</p>}
    </div>
  );
}

function ContribTable({ rows }: { rows: IndexContribRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[440px] text-[12px] tabular-nums">
        <thead>
          <tr className="border-b border-border/60 text-[11px] text-muted-foreground">
            <th className="py-1.5 pr-2 text-left font-medium">#</th>
            <th className="px-2 py-1.5 text-left font-medium">股票</th>
            <th className="px-2 py-1.5 text-right font-medium">权重</th>
            <th className="px-2 py-1.5 text-right font-medium">当日涨跌</th>
            <th className="px-2 py-1.5 text-right font-medium">贡献点</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((x, i) => (
            <tr key={x.symbol} className="border-b border-border/40 last:border-0">
              <td className="py-1.5 pr-2 text-muted-foreground">{i + 1}</td>
              <td className="px-2 py-1.5 font-medium">
                {x.name || x.symbol} <span className="text-[10px] font-normal text-muted-foreground">{x.symbol}</span>
                {x.halted && <span className="ml-1 rounded bg-muted px-1 py-0.5 text-[10px] font-normal text-muted-foreground" title="停牌:行情冻结,贡献按缺处理">停牌</span>}
              </td>
              <td className="px-2 py-1.5 text-right">{x.weight_pct === null ? "—" : `${x.weight_pct}%`}</td>
              <td className={cn("px-2 py-1.5 text-right", pctColor(x.change_pct))}>{x.change_pct === null ? "—" : signed(x.change_pct)}</td>
              <td className={cn("px-2 py-1.5 text-right font-semibold", pctColor(x.contrib_pp))}>{pp(x.contrib_pp)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** AI 页面上下文:读数、口径、时效、贡献榜、缺口都给全,AI 只解读不造数 */
export function indexContribSummary(r: IndexContribResult): string {
  const out = [
    `${r.index.label} 贡献分解(${r.index.quote_code})。${plain(r.summary)}`,
    `口径:${plain(r.note)}`,
    `时效:${plain(r.timeliness)}`,
  ];
  if (r.distortion) out.push(`失真:${plain(r.distortion.reading)}`);
  const fmtRow = (x: IndexContribRow, i: number) => `${i + 1}.${x.name || x.symbol}(${x.symbol}) 贡献 ${pp(x.contrib_pp)} 个百分点(权重 ${x.weight_pct ?? "—"}%,当日 ${pct(x.change_pct)}${x.halted ? ",停牌" : ""})`;
  const top = safeArray<IndexContribRow>(r.top).slice(0, 5);
  if (top.length) out.push("贡献前五:" + top.map(fmtRow).join(";"));
  const bottom = safeArray<IndexContribRow>(r.bottom).slice(0, 5);
  if (bottom.length) out.push("拖累前五:" + bottom.map(fmtRow).join(";"));
  out.push(`权重文件截至 ${r.weight_as_of ?? "—"},合计 ${r.weight_sum ?? "—"}%${r.weight_full ? "" : "(全表没读到,只用了证据里的部分)"}`);
  out.push(`覆盖:算出贡献 ${r.counted} 只,停牌 ${r.halted} 只,没取到行情 ${r.missing_quotes} 只`);
  if (!r.available) out.push(`整榜没算出来:${r.reason ?? "原因不明"}`);
  const gaps = safeArray<string>(r.gaps);
  if (gaps.length) out.push(`缺口:${gaps.join(";")}`);
  return out.join("\n");
}

export function IndexContribView({ r }: { r: IndexContribResult }) {
  const top = safeArray<IndexContribRow>(r.top);
  const bottom = safeArray<IndexContribRow>(r.bottom);
  const gap = r.distortion?.gap_pp ?? null;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
        <p><b className="text-foreground">{plain(r.summary)}</b></p>
        <p className="mt-0.5">{plain(r.note)}</p>
        <p className="mt-0.5 text-[11px]">{plain(r.timeliness)}</p>
      </div>
      <Section icon={Gauge} title={`指数与成分(${r.index.label})`}
        hint="指数涨跌拆到成分头上:贡献点 = 权重 × 当日涨跌幅(百分点)。失真 = 指数涨跌幅 − 成分等权平均,差得远说明涨跌集中在权重股(或权重股拖住指数)。"
        caliber="权重是官网月度收盘口径文件(截至 weight_as_of),不是实时权重,贡献点是近似分解;权重合计不一定等于 100%。停牌 / 没取到行情的成分贡献记「缺」,不填 0,也不算进等权平均。贡献榜是已发生涨跌的分解,不是排序推荐。"
        available={r.available} reason={r.reason ?? undefined}>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Stat label="指数涨跌幅" value={pct(r.index_change_pct)} className={pctColor(r.index_change_pct)}
            sub={r.quote_time ? `行情时间 ${r.quote_time}` : r.index_change_pct === null ? "没取到" : undefined} />
          <Stat label="成分等权平均" value={pct(r.equal_avg)} className={pctColor(r.equal_avg)} sub={`中位 ${pct(r.equal_median)}`} />
          <Stat label="失真(指数 − 等权)" value={pp(gap)} className={pctColor(gap)} sub={gap === null ? "指数或等权有一头没取到" : Math.abs(gap) < 0.3 ? "大体同步" : gap > 0 ? "权重股拉着走" : "权重股拖住"} />
          <Stat label="涨 : 跌 : 平" value={`${r.up ?? "—"} : ${r.down ?? "—"} : ${r.flat ?? "—"}`} sub={`有行情的 ${r.counted} 只里`} />
          <Stat label="贡献覆盖" value={`${r.counted} 只`} sub={`停牌 ${r.halted} · 没取到行情 ${r.missing_quotes}`} />
          <Stat label="贡献合计" value={pp(r.sum_contrib_pp)} className={pctColor(r.sum_contrib_pp)} sub={`前五名占绝对贡献 ${rate(r.top5_share)}`} />
          <Stat label="权重口径" value={r.weight_as_of ?? "—"} sub={`合计 ${r.weight_sum ?? "—"}%${r.weight_full ? "" : "(全表没读到)"}`} />
        </div>
        {r.distortion && <p className="mt-2 rounded-lg border border-border/60 px-3 py-2 text-[12px] leading-relaxed text-foreground">{plain(r.distortion.reading)}</p>}
      </Section>
      <Section icon={TrendingUp} title="贡献最大(前 10)"
        hint="把指数往上拉最多的成分。贡献点 = 权重 × 当日涨跌幅,单位是百分点。"
        caliber="按贡献点从大到小;权重月度口径 × 实时行情的近似分解。是已发生涨跌的拆解,不是排序推荐。">
        {top.length ? <ContribTable rows={top} /> : <p className="text-[13px] text-muted-foreground">一只贡献点都没算出来(权重或行情缺口,见下方)。</p>}
      </Section>
      <Section icon={TrendingDown} title="拖累最大(前 10)"
        hint="把指数往下拽最多的成分。"
        caliber="按贡献点从小到大;缺贡献点的不在榜里(记「缺」不填 0)。">
        {bottom.length ? <ContribTable rows={bottom} /> : <p className="text-[13px] text-muted-foreground">一只贡献点都没算出来(权重或行情缺口,见下方)。</p>}
      </Section>
      <GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} />
    </div>
  );
}

/**
 * 指数选择器:清单由响应的 `indexes` 驱动(后端 CONTRIB_INDEXES),前端不自己编一份。
 * 没读到清单就说「指数清单这次没读到」,不摆一排点不动的按钮。
 */
export function IndexPicker({ indexes, value, onChange, disabled, label = "看哪个指数" }: {
  indexes: { id: string; label: string }[]; value?: string; onChange: (id: string) => void; disabled?: boolean; label?: string;
}) {
  const list = safeArray<{ id: string; label: string }>(indexes);
  if (!list.length) {
    return <p className="text-[11px] text-muted-foreground">指数清单这次没读到,下面是默认指数的读数。</p>;
  }
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border/60 p-0.5 text-xs">
      {list.map((x) => (
        <button key={x.id} type="button" aria-pressed={value === x.id} onClick={() => onChange(x.id)} disabled={disabled}
          className={cn("rounded-md px-2 py-0.5 disabled:opacity-50", value === x.id ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:text-foreground")}>
          {x.label}
        </button>
      ))}
    </div>
  );
}

/** 换指数的成本说明:权重文件按天缓存,行情批每次现取;成分多的指数(上证综指 2239 只)要跑十几秒 */
export const INDEX_PICKER_HINT = "换指数会重取:权重文件按天缓存,行情批每次现取;成分多的指数(上证综指 2000 多只)要跑十几秒";

export function IndexContribTab({ day, refreshNonce, onBusy }: ViewTabProps) {
  // 选中指数(undefined = 后端的默认指数);进 useShortlineView 的 extra → 进依赖数组,换了必须重取
  const [index, setIndex] = useState<string | undefined>(undefined);
  const [st] = useShortlineView<IndexContribResult>("index_contrib", day, undefined, refreshNonce, onBusy, { index });
  const r = st.state === "done" ? st.data : null;
  useAiPage(r ? {
    key: `shortline:index-contrib:${day}:${index ?? r.index.id}`,
    title: `指数贡献 ${day} · ${r.index.label}`,
    context: indexContribSummary(r),
    suggestions: [
      "今天指数的涨跌是权重股拉着的,还是普涨普跌?按失真和涨跌家数读",
      "贡献前五里,谁的贡献点和它的权重最不相称,说明了什么已发生的现象",
      "指数涨、等权平均跌(或反过来)这种组合,历史上通常怎么读",
    ],
  } : null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <IndexPicker indexes={r?.indexes ?? []} value={index ?? r?.index.id} onChange={setIndex} />
        <span className="text-[11px] text-muted-foreground">{INDEX_PICKER_HINT}</span>
      </div>
      <ViewSlot st={st} label="指数贡献">{(d) => <IndexContribView r={d} />}</ViewSlot>
    </div>
  );
}
/**
 * 盯盘 · 市场云图:全市场按行业分组的矩形树图 —— 谁大谁小看面积,今天什么颜色看涨跌幅。
 * 面积口径可切(总市值 / 成交额);颜色红涨绿跌、幅度越深越大,停牌 / 无报价中性灰并单独计数(不当 0)。
 * 🔴 画布之外永远留一份文字榜(行业聚合表):手机上标签必糊,窄屏和降级都靠它读数,别让手机是一整片空画布。
 * 行业口径照后端 industry_caliber 标(主通道 = 东财行业 f100;经腾讯 hy2 备源时是「腾讯二级行业」,不互相比),不冒充申万;缺口逐条写在下面,取不到的写明原因。
 * 刷新节奏 15 秒静默重读(页面在后台就停),服务端 60 秒缓存兜底;首趟要翻全市场,慢是慢在取数不在画。
 * 描述已发生的读数,不是预测、不是推荐。
 */
import { useState } from "react";
import { LayoutGrid } from "lucide-react";
import { cn } from "@/lib/utils";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { useAiPage } from "../../../core/ai/pageContext";
import { useQuietReload } from "@/lib/quietReload";
import { Section } from "./FactsPanels";
import { RefreshButton, snapshotLine } from "./BoardFlowSection";
import { countColor, finite, plain, safeArray, yi } from "./format";
import { MarketTreemap, metricLabel } from "./MarketTreemap";
import { GapsAndSource, ViewSlot } from "./ViewBits";
import { groupAggregate, marketVisibleMin, VISIBLE_MIN_SHARE, type IndustryAggregate } from "./treemapScale";
import { useNowView, type ViewState } from "./useView";
import type { TreemapGroup, TreemapMetric, TreemapResult } from "./viewTypes";

/** 静默重读间隔:15 秒(云图承载的是「扫一遍全市场」,不是逐笔);服务端 prefer_cache 60 秒挡穿透 */
export const TREEMAP_RELOAD_MS = 15_000;

/** 首趟要翻全市场(约 60 页),之后走缓存 —— 这句话写在加载中,别让人以为卡死了 */
export const TREEMAP_SLOW_HINT = "首次全市场取数要跑一会儿(约 1-2 分钟),之后走缓存;页面切到后台就停,切回来接着取";

/**
 * AI 页面上下文:口径、时效、涨跌家数、面积居前的行业、缺口都给全,AI 只解读不造数。
 * 全市场级读数,和持仓、自选、成交无关。
 */
export function treemapSummary(r: TreemapResult | null): string | null {
  if (!r) return null;
  const snap = snapshotLine(r.snapshot, "复用 60 秒内缓存");
  const out = [`市场云图(${snap}):范围 ${plain(r.universe) || "没读到"},面积 = ${metricLabel(r.metric)}。${plain(r.summary)}`];
  const t = r.totals;
  out.push(`涨跌家数:涨 ${finite(t?.up) ?? "—"} · 跌 ${finite(t?.down) ?? "—"} · 平 ${finite(t?.flat) ?? "—"} · 停牌 / 无报价 ${finite(t?.suspended) ?? "—"}(合计 ${finite(t?.count) ?? "—"} 只)`);
  const top = groupAggregate(safeArray<TreemapGroup>(r.groups)).slice(0, 8);
  if (top.length) {
    out.push("面积居前的行业(前 8):" + top.map((g, i) =>
      `${i + 1}.${g.industry} ${g.count} 只(涨 ${g.up} · 跌 ${g.down} · 平 ${g.flat} · 停牌 ${g.suspended})${g.area === null ? " · 面积没读到" : ` · ${yi(g.area)}`}`).join(";"));
  }
  const unc = finite(r.uncategorized);
  if (unc !== null && unc > 0) out.push(`行业名没读到的 ${unc} 只,归在「未分组」里(缺口写在下面,不静默丢)`);
  if (!r.available) out.push(`整榜没算出来:${r.reason ?? "原因不明"}`);
  out.push(`口径:${plain(r.note)}`);
  out.push(`时效:${plain(r.timeliness)}`);
  const gaps = safeArray<string>(r.gaps);
  if (gaps.length) out.push(`缺口:${gaps.join(";")}`);
  return out.join("\n");
}

/** 文字榜:行业聚合表(家数 / 涨跌平 / 停牌 / 面积合计)。窄屏、降级、和画布并排都靠它 */
function IndustryTable({ rows, metric }: { rows: IndustryAggregate[]; metric: TreemapMetric }) {
  if (!rows.length) return <p className="text-[13px] text-muted-foreground">一个行业分组都没读到。</p>;
  const areaLabel = metricLabel(metric);
  return (
    <div className="overflow-x-auto">
      <table aria-label="行业聚合文字榜" className="w-full min-w-[560px] text-left text-[12px] tabular-nums">
        <thead className="text-[11px] text-muted-foreground">
          <tr>
            <th className="px-2 py-1 font-medium">#</th>
            <th className="px-2 py-1 font-medium">行业</th>
            <th className="px-2 py-1 text-right font-medium">家数</th>
            <th className="px-2 py-1 text-right font-medium">涨</th>
            <th className="px-2 py-1 text-right font-medium">跌</th>
            <th className="px-2 py-1 text-right font-medium">平</th>
            <th className="px-2 py-1 text-right font-medium">停牌 / 无报价</th>
            <th className="px-2 py-1 text-right font-medium">{areaLabel}合计</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g, i) => (
            <tr key={`${g.industry}-${i}`} className="border-t border-border/40">
              <td className="px-2 py-1 font-mono text-muted-foreground">{i + 1}</td>
              <td className="whitespace-nowrap px-2 py-1 font-medium">
                {g.industry}
                {g.board_code && <span className="ml-1 font-mono text-[10px] font-normal text-muted-foreground">{g.board_code}</span>}
              </td>
              <td className="px-2 py-1 text-right">{g.count}</td>
              <td className={cn("px-2 py-1 text-right", g.up > 0 && "text-danger")}>{g.up}</td>
              <td className={cn("px-2 py-1 text-right", g.down > 0 && "text-success")}>{g.down}</td>
              <td className="px-2 py-1 text-right text-muted-foreground">{g.flat}</td>
              <td className="px-2 py-1 text-right text-muted-foreground" title="停牌 / 无报价:涨跌幅记「缺」,不算进涨 / 跌 / 平">{g.suspended}</td>
              <td className="px-2 py-1 text-right font-mono">{g.area === null ? <span title={`${g.area_missing} 只的面积没读到`}>没读到</span> : yi(g.area)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 云图这一段:画布 + 图例 + 文字榜;四态(加载中 / 没取到 / 算不出来 / 有内容)都在这一件里 */
export function MarketMapView({ r, metric, onRefresh, busy, stale }: { r: TreemapResult; metric: TreemapMetric; onRefresh: () => void; busy?: boolean; stale?: string }) {
  const agg = groupAggregate(safeArray<TreemapGroup>(r.groups));
  const vis = marketVisibleMin(safeArray<TreemapGroup>(r.groups));
  const areaLabel = metricLabel(metric);
  const unc = finite(r.uncategorized);
  return (
    <Section icon={LayoutGrid} title="市场云图(行业 × 个股)" hint="全市场按行业分组的矩形树图:面积是口径值(总市值或成交额),颜色是当日涨跌幅。点行业可下钻,右上角面包屑回来。"
      caliber={plain(r.note)}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px]">
        <span className="text-muted-foreground">{snapshotLine(r.snapshot, "复用 60 秒内缓存")}</span>
        <span className="text-muted-foreground">· {plain(r.universe) || "范围没读到"}</span>
        <RefreshButton onRefresh={onRefresh} label="刷新" disabled={busy} />
      </div>
      {stale !== undefined && (
        <p role="status" className="mb-2 text-xs text-warning">最近一次刷新没取到:{stale || "原因不明"}。下面是上一次取到的内容。</p>
      )}
      {!r.available ? (
        <p className="text-[13px] text-muted-foreground">这一项没算出来:{plain(r.reason) || "原因不明"}。缺口和来源写在下面,不当成 0 只。</p>
      ) : !agg.length ? (
        <p className="text-[13px] text-muted-foreground">一个行业分组都没读到:云图不画,缺口和来源写在下面。</p>
      ) : (
        <>
          <p className="mb-2 text-[12px] leading-relaxed text-muted-foreground">
            <b className="text-foreground">{plain(r.summary)}</b>
            <span className="ml-1">涨 <b className={countColor("up")}>{finite(r.totals?.up) ?? "—"}</b> · 跌 <b className={countColor("down")}>{finite(r.totals?.down) ?? "—"}</b> · 平 <b>{finite(r.totals?.flat) ?? "—"}</b> · 停牌 / 无报价 <b>{finite(r.totals?.suspended) ?? "—"}</b>(合计 {finite(r.totals?.count) ?? "—"} 只)</span>
          </p>
          <MarketTreemap r={r} metric={metric} height={460} />
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            红涨绿跌 · 面积 = {areaLabel} · 行业口径:{r.industry_caliber || "东财行业(f100)"} · 停牌灰显(记「缺」,不当 0)
            {unc !== null && unc > 0 ? ` · 行业名没读到的 ${unc} 只归在「未分组」` : ""}
          </p>
          <p className="text-[11px] leading-relaxed text-muted-foreground/80">
            画出来 {vis.kept} 只 · 面积占比不到 {(VISIBLE_MIN_SHARE * 100).toFixed(2)}% 的 {vis.hidden} 只没画 · 面积没读到 {vis.missing} 只
          </p>
          <div className="mt-3 border-t border-dashed border-border pt-2">
            <div className="mb-1 text-[11px] font-semibold text-muted-foreground">行业聚合文字榜(按{areaLabel}合计排;手机和降级时以这张表为准)</div>
            <IndustryTable rows={agg} metric={metric} />
          </div>
        </>
      )}
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{plain(r.timeliness)}</p>
      <div className="mt-1"><GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} /></div>
    </Section>
  );
}

export function MarketMapTab() {
  const [metric, setMetric] = useState<TreemapMetric>("total_mv");
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [st, reload] = useNowView<TreemapResult>("market_treemap", { metric }, nonce, setBusy);
  // 静默重读:快照没过期就复用,不打上游;页面在后台就停(useQuietReload 的可见性门禁)
  useQuietReload(reload, TREEMAP_RELOAD_MS);
  const r = st.state === "done" ? st.data : null;
  useAiPage(r ? {
    key: `watch:map:${metric}`,
    title: `市场云图 · ${metricLabel(r.metric)}`,
    context: treemapSummary(r) ?? "",
    suggestions: [
      "今天面积居前的几个行业,涨跌家数各是什么组合(普涨还是分化)",
      "停牌 / 无报价的只数集中在哪些行业,说明什么已发生的现象",
      "换成成交额口径看面积,和总市值口径的排序差在哪",
    ],
  } : null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedToggle<TreemapMetric> label="云图面积口径" value={metric}
          options={[{ key: "total_mv", label: "总市值" }, { key: "amount", label: "成交额" }]}
          onChange={setMetric} disabled={busy} />
        <span className="text-[11px] text-muted-foreground">面积口径切换会重取一次(服务端 60 秒缓存兜底)</span>
      </div>
      <ViewSlot st={st} label="市场云图" slow={TREEMAP_SLOW_HINT}>
        {(d) => <MarketMapView r={d} metric={metric} onRefresh={() => setNonce((n) => n + 1)} busy={busy} stale={st.state === "done" ? st.stale : undefined} />}
      </ViewSlot>
    </div>
  );
}

/** 给测试和别处复用:ViewState → 云图那一段(不注册 AI 上下文、不轮询);四态都在这一件里 */
export function MarketMapSection({ st, metric = "total_mv", onRefresh }: { st: ViewState<TreemapResult>; metric?: TreemapMetric; onRefresh: () => void }) {
  if (st.state === "loading") {
    return (
      <Section icon={LayoutGrid} title="市场云图(行业 × 个股)">
        <p role="status" className="text-[13px] text-muted-foreground">云图加载中…</p>
        <p className="mt-1 text-[11px] text-muted-foreground/70">{TREEMAP_SLOW_HINT}</p>
      </Section>
    );
  }
  if (st.state === "failed") {
    return (
      <Section icon={LayoutGrid} title="市场云图(行业 × 个股)">
        <p role="status" className="text-[13px] text-muted-foreground">这次没取到:{st.why || "原因不明"}。不代表没有,点刷新重试。</p>
        <div className="mt-2"><RefreshButton onRefresh={onRefresh} label="重试" /></div>
      </Section>
    );
  }
  return <MarketMapView r={st.data} metric={metric} onRefresh={onRefresh} stale={st.stale} />;
}
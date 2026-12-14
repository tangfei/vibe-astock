/**
 * 盯盘 · 市场云图:全市场按行业分组的矩形树图 —— 谁大谁小看面积,今天什么颜色看涨跌幅。
 * 面积口径可切(总市值 / 成交额);颜色红涨绿跌、幅度越深越大,停牌 / 无报价中性灰并单独计数(不当 0)。
 * 🔴 画布之外永远留一份文字榜(行业聚合表):手机上标签必糊,窄屏和降级都靠它读数,别让手机是一整片空画布。
 * 行业口径照后端 industry_caliber 标(主通道 = 东财行业 f100;经腾讯 hy2 备源时是「腾讯二级行业」,不互相比),不冒充申万;缺口逐条写在下面,取不到的写明原因。
 * 刷新节奏 15 秒静默重读(页面在后台就停),服务端 60 秒缓存兜底;首趟要翻全市场,慢是慢在取数不在画。
 * 描述已发生的读数,不是预测、不是推荐。
 * 云图整段可点「全屏」放大看(2026-12-12 Simon):总市值 / 成交额两个口径都在全屏里切,切换不掉出全屏。
 * 分组头标涨跌家数、tooltip 给面积加权涨跌幅;悬停行业格浮出该行业个股排行面板(可排序,停牌 / 没读到记「缺」)。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LayoutGrid, Loader2, Maximize2, Minimize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { BTN_MINI } from "@/components/ui/btnStyles";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { useAiPage } from "../../../core/ai/pageContext";
import { useQuietReload } from "@/lib/quietReload";
import { Section } from "./FactsPanels";
import { RefreshButton, snapshotLine } from "./BoardFlowSection";
import { countColor, finite, plain, safeArray, yi } from "./format";
import { GroupRankPanel } from "./GroupRankPanel";
import { MarketTreemap, metricLabel } from "./MarketTreemap";
import { GapsAndSource } from "./ViewBits";
import { groupAggregate, MAP_LABEL, MAP_LEGEND_STOPS, MAP_SURFACE, pctLabelColor, pctToColor, type IndustryAggregate } from "./treemapScale";
import { useNowView, type ViewState } from "./useView";
import type { TreemapGroup, TreemapMetric, TreemapResult, TreemapStock } from "./viewTypes";

/** 静默重读间隔:15 秒(云图承载的是「扫一遍全市场」,不是逐笔);服务端 prefer_cache 60 秒挡穿透 */
export const TREEMAP_RELOAD_MS = 15_000;

/** 首趟要翻全市场(约 60 页),之后走缓存 —— 这句话写在加载中,别让人以为卡死了 */
export const TREEMAP_SLOW_HINT = "首次全市场取数要跑一会儿(约 1-2 分钟),之后走缓存;页面切到后台就停,切回来接着取";

/** 全屏时画布高度:全屏盒是视口高,扣掉切换条、段头与图例(约 250px);max() 保底,小屏不画一条缝 */
export const FS_CHART_HEIGHT = "max(300px, calc(100dvh - 250px))";
export const CHART_HEIGHT = "clamp(400px, 66dvh, 740px)";

const MAP_BACKGROUND_REFRESH = {
  unavailable: (r: TreemapResult) => r.available && r.groups?.length ? null : plain(r.reason) || "未返回可用的云图数据",
};

/** 悬停排行面板的关闭延时:离开画布后留这么一会儿,让鼠标能挪进面板;进了面板就取消(2026-12-12 Simon) */
export const HOVER_CLOSE_MS = 250;

/**
 * 云图整段的全屏(2026-12-12 Simon:市场云图要可以点击全屏,成交额口径也要能全屏看)。
 * 最佳实践两级:浏览器支持元素全屏就走原生 API(Esc 退出、顶层级、不跟别的浮层抢 z-index);
 * 不支持或被拒(iOS Safari 只许视频全屏、iframe 权限策略)就退回 fixed 遮罩 —— 同一个包裹 div,只换类。
 * 🔴 盒子包住的是整段(含面积口径切换条):全屏里切口径走重取、盒子留在原处,不会把人掉出全屏;
 * 画布高度换 CSS 长度串撑满视口,EChart 里的 ResizeObserver 跟着容器改尺寸。
 */
function useFullscreenBox() {
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [fs, setFs] = useState(false);
  const [overlay, setOverlay] = useState(false);

  // 原生档:Esc / 浏览器退出控件 → fullscreenElement 变 null,同步状态并把焦点还给触发按钮
  useEffect(() => {
    if (!fs || overlay) return;
    const onChange = () => {
      if (!document.fullscreenElement) { setFs(false); triggerRef.current?.focus(); }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [fs, overlay]);

  // 遮罩档:Esc 关闭、锁背景滚动、聚焦「退出全屏」(键盘用户有现成的退出路径)
  useEffect(() => {
    if (!fs || !overlay) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFs(false); };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    triggerRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [fs, overlay]);

  const toggle = () => {
    if (fs) {
      if (overlay) setFs(false);
      else document.exitFullscreen().catch(() => setFs(false));
      return;
    }
    let entered = false;
    try {
      const p = boxRef.current?.requestFullscreen?.();
      if (p && typeof p.then === "function") {
        entered = true;
        p.then(() => { setFs(true); triggerRef.current?.focus(); }).catch(() => { setOverlay(true); setFs(true); });
      }
    } catch { /* 同步抛错(个别权限策略)也走遮罩 */ }
    if (!entered) { setOverlay(true); setFs(true); }
  };
  return { boxRef, triggerRef, fs, toggle };
}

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

/** 云图这一段:画布 + 图例 + 文字榜;四态(加载中 / 没取到 / 算不出来 / 有内容)都在这一件里。fullscreen = 画布撑满全屏盒 */
export function MarketMapView({ r, metric, onRefresh, busy, stale, fullscreen = false }: { r: TreemapResult; metric: TreemapMetric; onRefresh: () => void; busy?: boolean; stale?: string; fullscreen?: boolean }) {
  const agg = useMemo(() => groupAggregate(safeArray<TreemapGroup>(r.groups)), [r.groups]);
  const [focus, setFocus] = useState("");
  const active = agg.some((g) => (g.industry || "未分组") === focus) ? focus : "";
  const chart = useMemo(() => active ? { ...r, groups: r.groups.filter((g) => (g.industry || "未分组") === active) } : r, [active, r]);
  const areaLabel = metricLabel(metric);
  const unc = finite(r.uncategorized);
  // 悬停行业排行面板(2026-12-12 Simon):落在哪个行业格上就浮出那组的个股排行;
  // 离开画布不立刻关 —— 留 HOVER_CLOSE_MS 让鼠标挪进面板,进了面板取消关闭;卸载时清掉定时器
  const [hover, setHover] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (closeTimer.current !== null) clearTimeout(closeTimer.current); }, []);
  const cancelHoverClose = useCallback(() => {
    if (closeTimer.current !== null) { clearTimeout(closeTimer.current); closeTimer.current = null; }
  }, []);
  const onIndustryHover = useCallback((industry: string | null) => {
    cancelHoverClose();
    if (industry !== null) { setHover(industry); return; }
    closeTimer.current = setTimeout(() => setHover(null), HOVER_CLOSE_MS);
  }, [cancelHoverClose]);
  // 悬停的名字对应回分组(画布里分组名是 g.industry || "未分组");找不到(比如重取后行业没了)就不画面板
  const hoverGroup = hover === null ? null : safeArray<TreemapGroup>(r.groups).find((g) => (g.industry || "未分组") === hover) ?? null;
  return (
    <Section icon={LayoutGrid} title="市场云图(行业 × 个股)" hint="点击色块聚焦行业，悬停行业格可查看个股排行。"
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
            <span>涨 <b className={countColor("up")}>{finite(r.totals?.up) ?? "—"}</b> · 跌 <b className={countColor("down")}>{finite(r.totals?.down) ?? "—"}</b> · 平 <b>{finite(r.totals?.flat) ?? "—"}</b> · 停牌 / 无报价 <b>{finite(r.totals?.suspended) ?? "—"}</b>(合计 {finite(r.totals?.count) ?? "—"} 只)</span>
          </p>
          <div className="overflow-hidden rounded-lg border border-slate-700/60" style={{ background: MAP_SURFACE, color: MAP_LABEL }}>
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/10 px-3 py-2 text-[11px]">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <label className="flex items-center gap-2">
                  <span className="sr-only">聚焦行业</span>
                  <select aria-label="聚焦行业" className="max-w-[11rem] rounded border border-slate-600 bg-slate-800 px-2 py-1 text-slate-100"
                    value={active} onChange={(e) => { setHover(null); setFocus(e.target.value); }}>
                    <option value="">全市场</option>
                    {agg.map((g) => <option key={g.industry} value={g.industry || "未分组"}>{g.industry || "未分组"}</option>)}
                  </select>
                </label>
                <span className="inline-flex min-w-[4.5rem] items-center gap-1.5 text-slate-300" role="status">
                  {busy && <><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />刷新中</>}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5" aria-label="涨跌幅色阶">
                {MAP_LEGEND_STOPS.map((stop) => <span key={stop} className="min-w-7 rounded-sm px-1 py-0.5 text-center tabular-nums"
                  style={{ background: pctToColor(stop), color: pctLabelColor(stop) }}>{stop < -4 ? "≤−7%" : stop > 4 ? "≥+7%" : `${stop > 0 ? "+" : ""}${stop}%`}</span>)}
                <span className="rounded-sm px-1 py-0.5" style={{ background: pctToColor(null), color: pctLabelColor(null) }}>停牌 / 缺报价</span>
              </div>
            </div>
            <div className="relative">
            <MarketTreemap r={chart} metric={metric} height={fullscreen ? FS_CHART_HEIGHT : CHART_HEIGHT} onIndustryHover={onIndustryHover}
              onIndustrySelect={(industry) => { if (!active) { setHover(null); setFocus(industry); } }} />
            {hoverGroup && (
              // 面板浮在画布右上角;鼠标挪进来时取消关闭(否则 globalout 一触发就没了,挪不进去)
              <div className="absolute right-2 top-2 z-20" onMouseEnter={cancelHoverClose}>
                <GroupRankPanel key={hoverGroup.industry || "未分组"} industry={hoverGroup.industry || "未分组"} stocks={safeArray<TreemapStock>(hoverGroup.stocks)} areaLabel={areaLabel} />
              </div>
            )}
            </div>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            红涨绿跌 · 面积 = {areaLabel} · 行业口径:{r.industry_caliber || "东财行业(f100)"} · 停牌灰显(记「缺」,不当 0)
            {unc !== null && unc > 0 ? ` · 行业名没读到的 ${unc} 只归在「未分组」` : ""}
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
  const [st, reload] = useNowView<TreemapResult>("market_treemap", { metric }, nonce, setBusy, MAP_BACKGROUND_REFRESH);
  // 静默重读:快照没过期就复用,不打上游;页面在后台就停(useQuietReload 的可见性门禁)
  useQuietReload(() => { if (!busy) reload(); }, TREEMAP_RELOAD_MS);
  const r = st.state === "done" ? st.data : null;
  const { boxRef, triggerRef, fs, toggle } = useFullscreenBox();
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
    // 全屏盒包住整段:原生全屏时浏览器把盒子铺到视口,遮罩档 fixed inset-0 —— 两档同一份类,元素不卸载
    <div ref={boxRef} className={cn("space-y-3", fs && "fixed inset-0 z-[60] overflow-y-auto bg-background p-4")}>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedToggle<TreemapMetric> label="云图面积口径" value={metric}
          options={[{ key: "total_mv", label: "总市值" }, { key: "amount", label: "成交额" }]}
          onChange={setMetric} disabled={busy} />
        <button type="button" ref={triggerRef} onClick={toggle} aria-pressed={fs} className={BTN_MINI}>
          {fs ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
          {fs ? "退出全屏" : "全屏"}
        </button>
        {fs && <span className="text-[11px] text-muted-foreground/70">Esc 退出</span>}
      </div>
      <MarketMapSection st={st} metric={metric} onRefresh={() => setNonce((n) => n + 1)} busy={busy} fullscreen={fs} />
    </div>
  );
}

/** 给测试和别处复用:ViewState → 云图那一段(不注册 AI 上下文、不轮询);四态都在这一件里 */
export function MarketMapSection({ st, metric = "total_mv", onRefresh, busy, fullscreen }: { st: ViewState<TreemapResult>; metric?: TreemapMetric; onRefresh: () => void; busy?: boolean; fullscreen?: boolean }) {
  if (st.state === "loading") {
    return (
      <Section icon={LayoutGrid} title="市场云图(行业 × 个股)">
        <p role="status" className="text-[13px] text-muted-foreground">市场云图加载中…</p>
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
  return <MarketMapView r={st.data} metric={st.data.metric ?? metric} onRefresh={onRefresh} stale={st.stale} busy={busy || st.busy} fullscreen={fullscreen} />;
}

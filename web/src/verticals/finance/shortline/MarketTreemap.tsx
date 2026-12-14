/**
 * 市场云图:行业 × 个股的矩形树图(ECharts treemap,canvas 渲染 —— 五千多个矩形只有 canvas 扛得住)。
 * 面积 = 总市值或成交额;颜色 = 当日涨跌幅(红涨绿跌,幅度越深越大,±7% 顶格);停牌 / 无报价中性灰 + 单独计数。
 * 叶子标签直接写「名称 + 涨跌幅」,不用悬停才看得到;块太小装不下就截断、重叠就隐藏,tooltip 里始终有全量。
 * 云图使用独立的实色色阶。工具提示沿用工作台主题。
 * 窄屏关闭全市场标签，聚焦单个行业后显示个股标签。
 * 只画已发生的读数(涨跌幅、市值、成交额),不写「可关注」这类措辞。
 */
import { useEffect, useMemo, useState } from "react";
import { EChart } from "@/components/ui/EChart";
import { tooltipStyle, usePalette } from "@/components/ui/chartPalette";
import type { ChartPalette } from "@/lib/backtestView";
import { finite, safeArray, signed, yi } from "./format";
import { MAP_LABEL, MAP_SURFACE, TREEMAP_VISIBLE_MIN_PX, groupHeadline, pctLabelColor, pctToColor } from "./treemapScale";
import type { TreemapGroup, TreemapMetric, TreemapResult, TreemapStock } from "./viewTypes";

/** 面积口径的中文名(页面上和图例里都用它,不写 total_mv 这种字段名) */
export const METRIC_LABEL: Record<TreemapMetric, string> = { total_mv: "总市值", amount: "成交额" };
export const metricLabel = (m: TreemapMetric | null | undefined): string => METRIC_LABEL[m as TreemapMetric] ?? METRIC_LABEL.total_mv;

const NARROW_QUERY = "(max-width: 1023px)";

/** 窄屏判定:和 Layout 的移动端判定同一个写法(matchMedia + change 监听),阈值取 tailwind 的 lg */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const q = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(q.matches);
    q.addEventListener("change", update);
    return () => q.removeEventListener("change", update);
  }, []);
  return narrow;
}

/** tooltip 里插的是后端给的名字,转义一下再拼(别让它带标签进来) */
function esc(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
const canvasText = (v: unknown): string => String(v ?? "").replace(/[{}|\r\n]/g, "");

/**
 * 分组头标签(2026-12-12 Simon:云图要看得见涨跌家数):行业名 + 涨 / 跌只数,红涨绿跌同叶子配色。
 * 用 echarts 的 rich 分段上色;窄屏(show=false)整条关掉 —— 375px 上标签必糊,文字榜兜底。
 */
function upperLabelCfg(show: boolean) {
  return {
    show, height: 23, fontSize: 11, color: MAP_LABEL, overflow: "truncate", padding: [0, 4],
    formatter: (x: { data?: Record<string, unknown> }) => {
      const d = x.data ?? {};
      const name = canvasText(d.name);
      if (!name) return "";
      const kids = Array.isArray(d.children) ? (d.children as TreemapStock[]) : null;
      if (!kids) return name;
      const h = groupHeadline(kids);
      const trend = h.wpct === null ? "" : ` {${h.wpct < 0 ? "down" : h.wpct > 0 ? "up" : "name"}|${signed(h.wpct)}}`;
      return `{name|${name}} {up|涨 ${h.up}} {down|跌 ${h.down}}${trend}`;
    },
    rich: {
      name: { color: MAP_LABEL, fontSize: 11, fontWeight: 700 },
      up: { color: "#ff9299", fontSize: 10 },
      down: { color: "#72e0b1", fontSize: 10 },
    },
  };
}

/**
 * 云图配置(纯函数,不碰 DOM —— 界面测试断言它构建出来的结构,不断言画布像素)。
 * 叶子 = 个股,分组 = 东财行业(f100);面积没读到的叶子按 0 布局(没面积就画不出来)并标 area_missing ——
 * tooltip 里写「没读到」,不写「0 亿」;缺口写在页面的 gaps 里,不在这里编数。
 */
export function buildTreemapOption(r: TreemapResult, p: ChartPalette, metric: TreemapMetric, mobile: boolean): Record<string, unknown> | null {
  const groups = safeArray<TreemapGroup>(r.groups);
  if (!groups.length) return null;
  const areaLabel = metricLabel(metric);
  const totalArea = groups.reduce((sum, group) => sum + safeArray<TreemapStock>(group.stocks)
    .reduce((area, s) => area + Math.max(0, finite(s.area) ?? 0), 0), 0);
  const data = groups.map((g) => ({
    name: g.industry || "未分组",
    board_code: g.board_code ?? null,
    itemStyle: { color: "#253244" },
    children: safeArray<TreemapStock>(g.stocks).map((s) => {
      const pct = s.suspended ? null : finite(s.pct);
      const area = finite(s.area);
      const share = totalArea > 0 && area !== null ? area / totalArea : 0;
      return ({
      name: s.name || s.code,
      // 面积没读到的按 0 布局(echarts 认面积,没面积就画不出来);另记一个标,tooltip 里写「没读到」不写「0 亿」
      value: Math.max(0, area ?? 0),
      area_missing: area === null,
      // 原始面积(没读到是 null):分组头 tooltip 与标签的面积加权用它 —— value 被兜成 0,分不清「没读到」和「真是 0」
      area,
      code: s.code,
      pct,
      suspended: !!s.suspended,
      industry: g.industry || "未分组",
      itemStyle: { color: pctToColor(pct) },
      label: {
        show: (!mobile || groups.length === 1) && share >= (mobile ? 0.003 : 0.00055),
        color: pctLabelColor(pct), fontSize: share >= 0.025 ? 19 : share >= 0.009 ? 14 : 10,
        fontWeight: share >= 0.009 ? 700 : 500,
      },
    }); }),
  }));
  return {
    // 五千多个矩形每 15 秒整份重建(notMerge),动画只会拖帧;首屏也不需要它
    animation: false,
    tooltip: {
      ...tooltipStyle(p), confine: true,
      formatter: (x: { data?: Record<string, unknown> }) => {
        const d = x.data ?? {};
        const kids = Array.isArray(d.children) ? (d.children as TreemapStock[]) : null;
        if (kids) {
          // 行业分组头:给的是这一组的只数与涨跌构成,外加面积加权涨跌幅(一组没有一个涨跌幅,加权的是整组偏强偏弱)
          const h = groupHeadline(kids);
          const w = h.wpct === null ? "" : ` · 加权 ${signed(h.wpct)}`;
          return `<b>${esc(String(d.name ?? ""))}</b> · ${h.count} 只(涨 ${h.up} · 跌 ${h.down} · 平 ${h.flat} · 停牌 / 无报价 ${h.suspended})${w}`;
        }
        const head = `<b>${esc(String(d.name ?? ""))}</b> <span style="opacity:.7">${esc(String(d.code ?? ""))}</span> · ${esc(String(d.industry ?? ""))}`;
        const pct = finite(d.pct as number | null);
        const pctLine = d.suspended === true || pct === null
          ? "涨跌幅:停牌 / 无报价(记「缺」,不当 0)"
          : `涨跌幅:${signed(pct)}`;
        const area = d.area_missing === true ? null : finite(d.value as number | null);
        return `${head}<br/>${pctLine}<br/>${areaLabel}:${area === null ? "没读到" : yi(area)}`;
      },
    },
    series: [{
      type: "treemap",
      roam: mobile ? false : true,
      nodeClick: false,
      left: 3, right: 3, top: 3, bottom: 3,
      // echarts 的 visibleMin 单位是平方像素:2px² 以下的矩形本来也看不见,省得画一堆糊点
      visibleMin: TREEMAP_VISIBLE_MIN_PX,
      breadcrumb: { show: false },
      upperLabel: upperLabelCfg(!mobile),
      // 叶子标签直接写「名称 + 涨跌幅」,不用悬停才看得到(2026-12-14 用户要求);
      // 分组节点自身没有 pct → 只写名字(构成在分组头与 tooltip);停牌 / 没取到行情 pct 是 null → 只写名字,不编一个数
      label: {
        show: !mobile || groups.length === 1, fontSize: 10, color: MAP_LABEL, overflow: "truncate", padding: [1, 3],
        formatter: (x: { data?: Record<string, unknown> }) => {
          const d = x.data ?? {};
          const name = canvasText(d.name);
          const pct = finite(d.pct as number | null);
          return pct === null ? name : `${name}\n${signed(pct)}`;
        },
      },
      // 五千多个小方块:标签装不下就截断、互相重叠就隐藏,别糊成一片
      labelLayout: { hideOverlap: true },
      itemStyle: { borderColor: MAP_SURFACE, gapWidth: 1, borderWidth: 0 },
      levels: [
        { upperLabel: { show: false }, itemStyle: { gapWidth: 4, borderWidth: 0, borderColor: MAP_SURFACE } },
        { upperLabel: upperLabelCfg(!mobile), itemStyle: { gapWidth: 1, borderWidth: 2, borderColor: "#253244" } },
        { itemStyle: { borderWidth: 0 } },
      ],
      data,
    }],
  };
}

/** 云图容器:窄屏自动关分组标题与缩放;没有分组(没取到 / 整榜空)时不画,文字榜兜底。height 同 EChart:px 数字或 CSS 长度串。
 * onIndustryHover(2026-12-12 Simon:悬停出行业排行面板):鼠标落在叶子上给它的行业,落在分组头上给分组名,离开画布给 null */
export function MarketTreemap({ r, metric, height = 460, onIndustryHover, onIndustrySelect }: { r: TreemapResult; metric: TreemapMetric; height?: number | string; onIndustryHover?: (industry: string | null) => void; onIndustrySelect?: (industry: string) => void }) {
  const p = usePalette();
  const narrow = useNarrow();
  const option = useMemo(() => buildTreemapOption(r, p, metric, narrow), [r, p, metric, narrow]);
  if (!option) return null;
  return (
    <EChart option={option} height={height} onNodeEvent={onIndustryHover ? (ev) => {
      const d = ev.data;
      if (ev.type === "out" || !d) { onIndustryHover(null); return; }
      // 叶子自带 industry;分组头没有 industry,认 children 拿分组名(数据里名字就是 g.industry || "未分组")
      if (typeof d.industry === "string" && d.industry) onIndustryHover(d.industry);
      else if (Array.isArray(d.children)) onIndustryHover(String(d.name ?? ""));
      else onIndustryHover(null);
    } : undefined} onNodeSelect={(d) => {
      if (Array.isArray(d.children) && typeof d.name === "string") onIndustrySelect?.(d.name);
      else if (typeof d.industry === "string") onIndustrySelect?.(d.industry);
    }} />
  );
}

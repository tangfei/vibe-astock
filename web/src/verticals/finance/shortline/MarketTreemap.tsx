/**
 * 市场云图:行业 × 个股的矩形树图(ECharts treemap,canvas 渲染 —— 五千多个矩形只有 canvas 扛得住)。
 * 面积 = 总市值或成交额;颜色 = 当日涨跌幅(红涨绿跌,幅度越深越大,±7% 顶格);停牌 / 无报价中性灰 + 单独计数。
 * 🔴 颜色全部从 chartPalette 的令牌取(treemapScale.pctToColor),这里不硬编码色值 —— 亮暗双模式都跟着主题走。
 * 窄屏(lg 以下)关掉分组标题、关掉缩放、开着面包屑:375px 上标签必糊,文字榜一直在下面兜底。
 * 只画已发生的读数(涨跌幅、市值、成交额),不写「可关注」这类措辞。
 */
import { useEffect, useMemo, useState } from "react";
import { EChart } from "@/components/ui/EChart";
import { tooltipStyle, usePalette } from "@/components/ui/chartPalette";
import type { ChartPalette } from "@/lib/backtestView";
import { finite, safeArray, signed, yi } from "./format";
import { TREEMAP_VISIBLE_MIN_PX, pctToColor } from "./treemapScale";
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

/**
 * 云图配置(纯函数,不碰 DOM —— 界面测试断言它构建出来的结构,不断言画布像素)。
 * 叶子 = 个股,分组 = 东财行业(f100);面积没读到的叶子按 0 布局(没面积就画不出来)并标 area_missing ——
 * tooltip 里写「没读到」,不写「0 亿」;缺口写在页面的 gaps 里,不在这里编数。
 */
export function buildTreemapOption(r: TreemapResult, p: ChartPalette, metric: TreemapMetric, mobile: boolean): Record<string, unknown> | null {
  const groups = safeArray<TreemapGroup>(r.groups);
  if (!groups.length) return null;
  const areaLabel = metricLabel(metric);
  const data = groups.map((g) => ({
    name: g.industry || "未分组",
    board_code: g.board_code ?? null,
    children: safeArray<TreemapStock>(g.stocks).map((s) => ({
      name: s.name || s.code,
      // 面积没读到的按 0 布局(echarts 认面积,没面积就画不出来);另记一个标,tooltip 里写「没读到」不写「0 亿」
      value: finite(s.area) === null ? 0 : finite(s.area)!,
      area_missing: finite(s.area) === null,
      code: s.code,
      pct: finite(s.pct),
      suspended: !!s.suspended,
      industry: g.industry,
      itemStyle: { color: pctToColor(s.pct, p) },
    })),
  }));
  return {
    // 五千多个矩形每 15 秒整份重建(notMerge),动画只会拖帧;首屏也不需要它
    animation: false,
    tooltip: {
      ...tooltipStyle(p), confine: true,
      formatter: (x: { data?: Record<string, unknown> }) => {
        const d = x.data ?? {};
        const kids = Array.isArray(d.children) ? (d.children as Record<string, unknown>[]) : null;
        if (kids) {
          // 行业分组头:给的是这一组的只数与涨跌构成,不给「涨跌幅」(一组没有一个涨跌幅)
          let up = 0; let down = 0; let flat = 0; let susp = 0;
          for (const k of kids) {
            const v = finite(k.pct as number | null);
            if (k.suspended === true || v === null) susp += 1;
            else if (v! > 0) up += 1;
            else if (v! < 0) down += 1;
            else flat += 1;
          }
          return `<b>${esc(String(d.name ?? ""))}</b> · ${kids.length} 只(涨 ${up} · 跌 ${down} · 平 ${flat} · 停牌 / 无报价 ${susp})`;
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
      nodeClick: "zoomToNode",
      // echarts 的 visibleMin 单位是平方像素:2px² 以下的矩形本来也看不见,省得画一堆糊点
      visibleMin: TREEMAP_VISIBLE_MIN_PX,
      breadcrumb: { show: true, height: 22, emptyItemWidth: 28 },
      upperLabel: { show: !mobile, height: 20, color: p.strong, fontSize: 11 },
      label: { show: !mobile, fontSize: 10, color: p.tooltipText },
      itemStyle: { borderColor: p.axis, gapWidth: 1, borderWidth: 1 },
      levels: [
        { upperLabel: { show: !mobile, height: 20, color: p.strong, fontSize: 11 }, itemStyle: { gapWidth: 2, borderWidth: 2, borderColor: p.axis } },
        { itemStyle: { gapWidth: 1, borderWidth: 0 } },
      ],
      data,
    }],
  };
}

/** 云图容器:窄屏自动关分组标题与缩放;没有分组(没取到 / 整榜空)时不画,文字榜兜底。height 同 EChart:px 数字或 CSS 长度串 */
export function MarketTreemap({ r, metric, height = 460 }: { r: TreemapResult; metric: TreemapMetric; height?: number | string }) {
  const p = usePalette();
  const narrow = useNarrow();
  const option = useMemo(() => buildTreemapOption(r, p, metric, narrow), [r, p, metric, narrow]);
  if (!option) return null;
  return <EChart option={option} height={height} />;
}
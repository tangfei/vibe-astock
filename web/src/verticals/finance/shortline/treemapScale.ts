/**
 * 市场云图的纯逻辑:涨跌幅 → 颜色档位、行业聚合(文字榜兜底用)、微小矩形过滤。
 * 专用色阶以不透明色绘制，平盘与缺报价分色。标签对比度按方块实际颜色计算。
 * 无 DOM、无 echarts:界面测试和纯函数测试都能直接跑。
 */
import { finite } from "./format";
import type { TreemapGroup, TreemapStock } from "./viewTypes";

/** 幅度顶格:|涨跌幅| 到 7% 就用最深的一档,再大也不更深(涨停板 10% / 20% 不至于糊成一片) */
export const PCT_FULL = 7;
export const MAP_SURFACE = "#161e2a";
export const MAP_LABEL = "#eef3f8";
export const MAP_LEGEND_STOPS = [-PCT_FULL, -4, -2, 0, 2, 4, PCT_FULL] as const;
/** 微小矩形阈值:面积占全市场不到这个比例的叶子不画(0.02%,约 ±7% 顶格那条线的另一半) */
export const VISIBLE_MIN_SHARE = 0.0002;
/** echarts treemap 的 `visibleMin` 单位是**平方像素**(不是占比):2px² 以下的矩形本来也看不见 */
export const TREEMAP_VISIBLE_MIN_PX = 2;

type Rgb = readonly [number, number, number];
const RISE: readonly Rgb[] = [[99, 48, 64], [162, 53, 76], [204, 62, 82], [246, 107, 107]];
const FALL: readonly Rgb[] = [[29, 77, 66], [24, 118, 87], [17, 151, 106], [53, 196, 139]];
const LEVELS = [0, 2, 4, PCT_FULL];

function mapRgb(pct: number | null | undefined): Rgb {
  const n = finite(pct);
  if (n === null) return [77, 86, 100];
  if (n === 0) return [43, 53, 69];
  const scale = n > 0 ? RISE : FALL;
  const magnitude = Math.min(Math.abs(n), PCT_FULL);
  const index = magnitude <= 2 ? 0 : magnitude <= 4 ? 1 : 2;
  const fraction = (magnitude - LEVELS[index]!) / (LEVELS[index + 1]! - LEVELS[index]!);
  const mix = (channel: 0 | 1 | 2) => Math.round(scale[index]![channel] + (scale[index + 1]![channel] - scale[index]![channel]) * fraction);
  return [mix(0), mix(1), mix(2)];
}

export function pctToColor(pct: number | null | undefined): string {
  return `rgb(${mapRgb(pct).join(", ")})`;
}

export function pctLabelColor(pct: number | null | undefined): string {
  const [r, g, b] = mapRgb(pct).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

/** 一个行业的聚合(文字榜兜底、云图分组头都用它) */
export interface IndustryAggregate {
  industry: string;
  board_code: string | null;
  /** 这个行业的只数 */
  count: number;
  up: number; down: number; flat: number;
  /** 停牌 / 无报价的只数:和涨 / 跌 / 平分开计,不混进平盘 */
  suspended: number;
  /** 面积合计(元);一只都没读到是 null,不写 0 */
  area: number | null;
  /** 面积没读到的只数(记「缺」) */
  area_missing: number;
}

/**
 * 行业聚合:逐组数家数、涨 / 跌 / 平 / 停牌、面积合计。按面积从大到小(没读到的排最后),
 * 同名行业保持后端给的顺序(后端已按名字分组,这里不再合并)。
 */
export function groupAggregate(groups: TreemapGroup[]): IndustryAggregate[] {
  const rows: IndustryAggregate[] = groups.map((g) => {
    const stocks = Array.isArray(g.stocks) ? g.stocks : [];
    let area = 0; let areaSeen = false; let areaMissing = 0;
    let up = 0; let down = 0; let flat = 0; let suspended = 0;
    for (const s of stocks) {
      const a = finite(s.area);
      if (a === null) areaMissing += 1; else { area += a; areaSeen = true; }
      const pct = finite(s.pct);
      if (s.suspended || pct === null) suspended += 1;
      else if (pct! > 0) up += 1;
      else if (pct! < 0) down += 1;
      else flat += 1;
    }
    return {
      industry: g.industry, board_code: g.board_code ?? null,
      count: stocks.length, up, down, flat, suspended,
      area: areaSeen ? area : null, area_missing: areaMissing,
    };
  });
  return rows.sort((a, b) => (b.area ?? -1) - (a.area ?? -1) || a.industry.localeCompare(b.industry, "zh-CN"));
}

/** 分组头的聚合读数:家数、涨 / 跌 / 平、停牌分开计,外加面积加权涨跌幅(云图分组头、悬停排行面板都用它) */
export interface GroupHeadline {
  count: number;
  up: number; down: number; flat: number;
  /** 停牌 / 无报价的只数:和涨 / 跌 / 平分开计,不混进平盘 */
  suspended: number;
  /** 面积加权涨跌幅(%):只数按面积加权;涨跌幅或面积没读到的一只不计入权重,一只都计不进是 null,不写 0 */
  wpct: number | null;
}

/**
 * 一个行业分组的聚合(分组头文字与悬停排行面板共用):数家数、涨 / 跌 / 平 / 停牌,
 * 再按面积算加权涨跌幅 —— 一组没有一个涨跌幅,加权的是「这组整体偏强还是偏弱」,不是某只的价。
 * 面积没读到或为 0 的叶子不计入权重(记「缺」,不当 0);停牌 / 无报价的也不计。
 */
export function groupHeadline(stocks: TreemapStock[]): GroupHeadline {
  const list = Array.isArray(stocks) ? stocks : [];
  let up = 0; let down = 0; let flat = 0; let suspended = 0;
  let wsum = 0; let wtotal = 0;
  for (const s of list) {
    const pct = finite(s.pct);
    if (s.suspended || pct === null) suspended += 1;
    else if (pct! > 0) up += 1;
    else if (pct! < 0) down += 1;
    else flat += 1;
    const a = finite(s.area);
    if (!s.suspended && pct !== null && a !== null && a > 0) { wsum += pct! * a; wtotal += a; }
  }
  return { count: list.length, up, down, flat, suspended, wpct: wtotal > 0 ? wsum / wtotal : null };
}

/** 排行面板的排序键:涨跌幅 / 面积(口径值) / 名称;方向 desc = 大 → 小 */
export type RankKey = "pct" | "area" | "name";
export type RankDir = "desc" | "asc";

/**
 * 行业个股排行(纯函数):按 key 排,取不到的一律排最后(两个方向都是)—— 记「缺」不垫底充数,也不当 0;
 * 名称按中文拼音(localeCompare zh-CN)。不动原数组。
 */
export function rankRows(stocks: TreemapStock[], key: RankKey, dir: RankDir = "desc"): TreemapStock[] {
  const list = Array.isArray(stocks) ? [...stocks] : [];
  const sign = dir === "desc" ? -1 : 1;
  list.sort((a, b) => {
    if (key === "name") return sign * (a.name || a.code).localeCompare(b.name || b.code, "zh-CN");
    const av = key === "pct" ? finite(a.pct) : finite(a.area);
    const bv = key === "pct" ? finite(b.pct) : finite(b.area);
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return sign * (av - bv);
  });
  return list;
}

export interface VisibleMinResult {
  /** 画出来的只数 */
  kept: number;
  /** 面积占比不到阈值、被合并隐藏的只数 */
  hidden: number;
  /** 面积没读到的只数(画不出来,记「缺」) */
  missing: number;
  /** 全市场面积合计(元);一只都没读到是 null */
  total: number | null;
}

/**
 * 微小矩形过滤的账:按面积占比数出「画得出来 / 被隐藏 / 面积没读到」各多少只。
 * echarts 自己按平方像素隐藏(`visibleMin`),这里按占比数一遍,好在页面上写明隐藏了多少只 ——
 * 不然用户看到的矩形比实际只数少,却不知道为什么。
 */
export function visibleMinFilter(stocks: TreemapStock[], minShare: number = VISIBLE_MIN_SHARE): VisibleMinResult {
  const list = Array.isArray(stocks) ? stocks : [];
  let total = 0; let totalSeen = false; let missing = 0;
  for (const s of list) {
    const a = finite(s.area);
    if (a === null) missing += 1; else { total += a; totalSeen = true; }
  }
  if (!totalSeen || total <= 0) return { kept: 0, hidden: 0, missing: list.length, total: totalSeen ? total : null };
  let kept = 0; let hidden = 0;
  for (const s of list) {
    const a = finite(s.area);
    if (a === null) continue;
    if (a / total >= minShare) kept += 1; else hidden += 1;
  }
  return { kept, hidden, missing, total };
}

/** 全市场叶子的面积账(云图下方那行「画出来多少只、隐藏多少只」) */
export function marketVisibleMin(groups: TreemapGroup[], minShare: number = VISIBLE_MIN_SHARE): VisibleMinResult {
  const leaves: TreemapStock[] = [];
  for (const g of Array.isArray(groups) ? groups : []) for (const s of Array.isArray(g.stocks) ? g.stocks : []) leaves.push(s);
  return visibleMinFilter(leaves, minShare);
}

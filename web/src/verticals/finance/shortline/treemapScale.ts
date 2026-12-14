/**
 * 市场云图的纯逻辑:涨跌幅 → 颜色档位、行业聚合(文字榜兜底用)、微小矩形过滤。
 * 🔴 颜色一律从 chartPalette 的令牌取(涨 = `rise` / 跌 = `fall`,A 股红涨绿跌),这里不硬编码任何色值;
 *    停牌 / 没取到行情是 null → 中性灰 + 单独计数,**不当 0**(0 是平盘,是另一个意思)。
 * 无 DOM、无 echarts:界面测试和纯函数测试都能直接跑。
 */
import type { ChartPalette } from "@/lib/backtestView";
import { finite } from "./format";
import type { TreemapGroup, TreemapStock } from "./viewTypes";

/** 幅度顶格:|涨跌幅| 到 7% 就用最深的一档,再大也不更深(涨停板 10% / 20% 不至于糊成一片) */
export const PCT_FULL = 7;
/** 最小可见深度(饱和度地板):一点点涨跌也要看得见 —— 2026-12-14 用户反馈浅色主题下发虚
 *  (参考云图连 +0.1% 都是实的红/绿),地板 0.3 → 0.55;色相仍取自令牌,这里只动透明度 */
export const ALPHA_MIN = 0.55;
/** 平盘(恰好 0)用中性色的淡档:和「停牌灰」区分开 —— 平盘是读到的,停牌是没读到 */
export const ZERO_ALPHA = 0.18;
/** 微小矩形阈值:面积占全市场不到这个比例的叶子不画(0.02%,约 ±7% 顶格那条线的另一半) */
export const VISIBLE_MIN_SHARE = 0.0002;
/** echarts treemap 的 `visibleMin` 单位是**平方像素**(不是占比):2px² 以下的矩形本来也看不见 */
export const TREEMAP_VISIBLE_MIN_PX = 2;

/**
 * 给令牌加透明度。调色板给的是 `hsl(h, s%, l%)` 或 `#rrggbb`(Node 里没有 document 时的兜底色),
 * 两种都认;认不出的原样返回 —— 宁可颜色不淡,也不要把图配色配崩。
 */
export function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  const hsl = /^hsla?\(([^)]+)\)$/i.exec(color);
  if (hsl) {
    const p = hsl[1]!.split(",").map((x) => x.trim());
    if (p.length >= 3) return `hsla(${p[0]}, ${p[1]}, ${p[2]}, ${a.toFixed(3)})`;
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a.toFixed(3)})`;
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color);
  if (rgb) {
    const p = rgb[1]!.split(",").map((x) => x.trim());
    if (p.length >= 3) return `rgba(${p[0]}, ${p[1]}, ${p[2]}, ${a.toFixed(3)})`;
  }
  return color;
}

/** 幅度 → 深度:|pct| 越小越浅,到 PCT_FULL 顶格(1)。
 *  开方曲线而不是线性:小幅度快速爬向饱和(A 股多数交易日在 ±3% 内,线性 ramps 全糊在地板上),
 *  大幅度趋近顶格,单调性不变。 */
export function depthAlpha(pct: number): number {
  const t = Math.min(Math.sqrt(Math.abs(pct) / PCT_FULL), 1);
  return ALPHA_MIN + (1 - ALPHA_MIN) * t;
}

/**
 * 一个叶子的填充色:涨红、跌绿、幅度越大越深;恰好 0 是中性淡档;null(停牌 / 没取到行情)是中性灰。
 */
export function pctToColor(pct: number | null | undefined, p: ChartPalette): string {
  const n = finite(pct);
  if (n === null) return p.neutral;
  if (n === 0) return withAlpha(p.neutral, ZERO_ALPHA);
  return withAlpha(n > 0 ? p.rise : p.fall, depthAlpha(n));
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
/**
 * 公司档案的界面数据(后端见 orchestrator/src/finance/stock_dossier.ts)。
 *
 * 口径照抄后端,不换算:主营占比 / 毛利率是源给的小数(0.86 = 86%),股东占比是百分数(41.23 = 41.23%);
 * 股本单位是股,只显示时折成亿 / 万股;市值单位是元,只显示时折成亿元。
 * 🔴 取不到的写「没取到」,不写成 0;只描述已披露的结构,不出买卖建议、目标价与择时。
 */
import { amountText } from "./earningsBrief.ts";

export interface ConceptRow { name: string; code: string | null; change_pct: number | null; lead: string | null }
export interface BusinessRow { period: string; split: string; item: string; revenue: number | null; share: number | null; gross_margin: number | null }
export interface HolderRow { rank: number; name: string; shares: number | null; ratio: number | null; change: string | null; holder_type: string | null }
export interface HolderTable { period: string | null; rows: HolderRow[] }

export interface StockDossierResult {
  symbol: string;
  name: string | null;
  industry: string | null;
  list_date: string | null;
  total_shares: number | null;
  float_shares: number | null;
  market_cap: number | null;
  float_market_cap: number | null;
  concepts: ConceptRow[];
  business: BusinessRow[];
  business_periods: string[];
  holders: HolderTable;
  free_holders: HolderTable;
  fetched_at: string | null;
  cached: boolean;
  generated_at: string;
  gaps: string[];
  sources: string[];
}

/** 主营构成的口径顺序,和后端同一份(有测试对着) */
export const SPLIT_ORDER = ["按产品", "按行业", "按地区"] as const;

/** 股本:股 → 亿股 / 万股;没取到写「没取到」,不写 0 */
export function sharesText(v: number | null): string {
  if (v === null) return "没取到";
  const a = Math.abs(v);
  return a >= 1e8 ? `${(v / 1e8).toFixed(2)} 亿股` : a >= 1e4 ? `${(v / 1e4).toFixed(2)} 万股` : `${v} 股`;
}

/** 源给的小数占比(0.8642)→ 百分数文本;没取到写「—」 */
export function ratioText(v: number | null): string {
  return v === null ? "—" : `${(v * 100).toFixed(2)}%`;
}

/** 已经是百分数的涨跌(板块当日涨跌)→ 带符号文本 */
export function pctText(v: number | null): string {
  return v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

const orMissing = (v: string | null, what: string) => v ?? `${what}没取到`;

/** 给「问 Agent」的几行:公司概况、概念板块、主营占比、两张股东表、缺口与口径。截断只截列表长度,不改数 */
export function dossierSummary(res: StockDossierResult | null): string[] {
  if (!res) return [];
  const lines: string[] = [];
  const basics = [
    `${orMissing(res.name, "公司名")}(${res.symbol})`,
    res.industry ? `行业 ${res.industry}` : "行业没取到",
    res.list_date ? `上市 ${res.list_date}` : "上市日没取到",
    `总股本 ${sharesText(res.total_shares)}`,
    `流通股本 ${sharesText(res.float_shares)}`,
    `总市值 ${amountText(res.market_cap, "元")}`,
    `流通市值 ${amountText(res.float_market_cap, "元")}`,
  ];
  lines.push(`【公司概况】${basics.join(" · ")}`);
  if (res.concepts.length) {
    const shown = res.concepts.slice(0, 12).map((c) => c.name).join("、");
    lines.push(`【概念·板块】(共 ${res.concepts.length} 个)${shown}${res.concepts.length > 12 ? ` 等 ${res.concepts.length} 个` : ""}`);
  } else {
    lines.push("【概念·板块】没取到或为空");
  }
  if (res.business.length) {
    const period = res.business[0]!.period;
    const bySplit = new Map<string, string[]>();
    for (const b of res.business) {
      const cell = b.share === null ? `${b.item} 占比没取到` : `${b.item} ${ratioText(b.share)}`;
      const g = bySplit.get(b.split) ?? [];
      g.push(cell);
      bySplit.set(b.split, g);
    }
    lines.push(`【主营构成 · ${period}】${[...bySplit.entries()].map(([split, cells]) => `${split}: ${cells.join("、")}`).join("; ")}`);
  } else {
    lines.push("【主营构成】没取到或为空");
  }
  for (const [label, t] of [["【十大股东】", res.holders], ["【十大流通股东】", res.free_holders]] as const) {
    if (!t.rows.length) { lines.push(`${label}没取到或为空`); continue; }
    const head = t.rows.length > 5 ? "(前 5 名)" : "";
    const shown = t.rows.slice(0, 5).map((h) => `${h.name} ${h.ratio === null ? "占比没取到" : `${h.ratio.toFixed(2)}%`}`).join("、");
    lines.push(`${label} · ${t.period ?? "报告期没取到"} ${head}${shown}${t.rows.length > 5 ? ` 等 ${t.rows.length} 名` : ""}`);
  }
  if (res.gaps.length) lines.push(`【缺口·档案】${res.gaps.join("; ")}`);
  lines.push("【口径·档案】数字是东财 F10 披露原值:主营占比 / 毛利率是源给的小数,股东占比是百分数;只描述已披露的结构,不含买卖建议。");
  return lines;
}
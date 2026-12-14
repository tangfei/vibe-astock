/**
 * 策略筛选的界面数据(后端见 orchestrator/src/finance/strategy_screen.ts)。
 * 纪律与候选池一致:门槛逐条判满足 / 不满足 / 缺数据,缺数据既不算满足也不算不满足;
 * 打分维度逐项给算式,缺分维度按其余权重归一到 100;取不到的写原因,不显示成 0。
 * 输出是门槛判定、得分与关键指标,供逐项复核 —— 不是买卖建议。
 */
import { STATE_META, UNIVERSES, VERDICT_TABS, rowsOfTab, type CheckState, type UniverseId } from "./candidates.ts";

export type { CheckState, UniverseId };
export { STATE_META, VERDICT_TABS, rowsOfTab };

// ────────────────────────── 与后端同构的结果类型 ──────────────────────────

export type ScoreDimId = "spread" | "valuation" | "dividend" | "cashflow" | "reform" | "region_liquidity";

export interface StrategyGates {
  pe_max: number | null;
  div_yield_min: number;
  spread_min_pp: number;
  div_years_min: number;
  payout_min: number;
  cfo_years_min: number;
  cfo_np_min: number;
  debt_max: number | null;
  amount_min_yi: number;
  regions: string[];
  exclude_st: boolean;
  controller_state: boolean;
}
export interface StrategyScoring { weights: Record<ScoreDimId, number>; dividend_tax_pct: number }
export interface StrategyRules { gates: StrategyGates; scoring: StrategyScoring; top_n: number; deep_cap: number }

/** need = 门槛「要满足还差什么」的确定性反推(后端 strategy_screen.ts 同构);可选 —— 旧结果里没有 */
export interface StrategyGate { id: string; label: string; state: CheckState; shown: string; value: number | null; source: string; need?: string }
export interface StrategyScore { id: ScoreDimId; label: string; weight: number; score: number | null; formula: string; shown: string }

export interface StockIndicators {
  name: string;
  price: number | null;
  pe_ttm: number | null;
  pb: number | null;
  market_cap_yi: number | null;
  amount_yi: number | null;
  turnover_pct: number | null;
  st: boolean | null;
  halted: boolean | null;
  div_dps_ttm: number | null;
  div_yield_ttm: number | null;
  div_yield_after_tax: number | null;
  spread_pp: number | null;
  div_years: number | null;
  payout: number | null;
  /** 以下参考口径字段后端 2026-12-14 起才有;可选,旧结果里没这些键 */
  div_dps_fy?: number | null;
  div_fy?: string | null;
  eps_fy?: number | null;
  np_latest?: number | null;
  cfo_latest?: number | null;
  annual_periods?: number;
  cfo_np_q?: number | null;
  cfo_np_q_period?: string | null;
  bond_10y?: number | null;
  cfo_years: number | null;
  cfo_np: number | null;
  debt_ratio: number | null;
  top_region: string | null;
  top_region_share: number | null;
  region_hit: boolean | null;
  controller_nature: string | null;
  controller_state: boolean | null;
}

export interface StrategyRow {
  deep_status?: "evaluated" | "skipped_limit" | "not_eligible";
  score_coverage_pct?: number;
  symbol: string;
  name: string;
  verdict: CheckState;
  deep: boolean;
  gates: StrategyGate[];
  scores: StrategyScore[];
  total: number | null;
  total_shown: string;
  missing_dims: string[];
  /** 标注出来的参考口径(复核参考,不替代门槛判定);可选 —— 旧结果里没有 */
  refs?: string[];
  ind: StockIndicators;
}

export interface StrategyScreenResult {
  universe: { id: string; label: string; size: number; as_of: string | null; source: string };
  rules: StrategyRules;
  benchmark: { bond_10y: number | null; as_of: string | null; source: string };
  deep: { cap: number; attempted: number; done: number; truncated: boolean };
  rows: StrategyRow[];
  counts: Record<CheckState, number>;
  top: string[];
  calibers: string[];
  checklist: string[];
  risks: string[];
  etf_note: string;
  framing: string;
  generated_at: string;
  gaps: string[];
  sources: string[];
}

// ────────────────────────── 与后端同序同名的展示名单 ──────────────────────────

/** 和后端 REGION_IDS 同序同名 */
export const REGIONS = ["京津冀", "长三角", "珠三角"] as const;

/** 和后端 DIM_LABELS 同序同名(打分维度的界面标签) */
export const DIMS: readonly { id: ScoreDimId; label: string }[] = [
  { id: "spread", label: "股息率与国债利差" },
  { id: "valuation", label: "估值" },
  { id: "dividend", label: "分红可持续性" },
  { id: "cashflow", label: "现金流质量" },
  { id: "reform", label: "改革与市值管理催化" },
  { id: "region_liquidity", label: "地区与流动性" },
] as const;

// ────────────────────────── 表单 ──────────────────────────

export interface StrategyForm {
  universe: UniverseId;
  /** 两道可关的门:勾上才填数字,不勾发 null(后端不设这道门) */
  pe_gate: boolean; pe_max: string;
  debt_gate: boolean; debt_max_pct: string;
  div_yield_min: string; spread_min_pp: string; div_years_min: string;
  /** 百分数,提交时 ÷100 换成后端的小数 */
  payout_min_pct: string;
  cfo_years_min: string; cfo_np_min: string;
  amount_min_yi: string;
  regions: string[];
  exclude_st: boolean;
  controller_state: boolean;
  weights: Record<ScoreDimId, string>;
  dividend_tax_pct: string;
  top_n: string;
  deep_cap: string;
}

export const defaultForm = (): StrategyForm => ({
  universe: "watch",
  pe_gate: true, pe_max: "15",
  debt_gate: false, debt_max_pct: "60",
  div_yield_min: "4", spread_min_pp: "1.5", div_years_min: "3",
  payout_min_pct: "30",
  cfo_years_min: "3", cfo_np_min: "0.8",
  amount_min_yi: "0.5",
  regions: [...REGIONS],
  exclude_st: true,
  controller_state: true,
  weights: { spread: "25", valuation: "20", dividend: "20", cashflow: "15", reform: "0", region_liquidity: "10" },
  dividend_tax_pct: "10",
  top_n: "15",
  deep_cap: "60",
});

/** 数字字段的界面范围(与后端 parseStrategyRules 的钳制一致,提前拦一道) */
const RANGES: Record<string, { min: number; max: number; int?: boolean; what: string }> = {
  pe_max: { min: 0.5, max: 200, what: "市盈率上限" },
  div_yield_min: { min: 0, max: 100, what: "股息率下限" },
  spread_min_pp: { min: -10, max: 100, what: "利差下限" },
  div_years_min: { min: 0, max: 50, int: true, what: "连续分红年数" },
  payout_min_pct: { min: 0, max: 500, what: "分红率下限" },
  cfo_years_min: { min: 0, max: 50, int: true, what: "经营现金流年数" },
  cfo_np_min: { min: -10, max: 100, what: "现金流 / 净利润下限" },
  debt_max_pct: { min: 0, max: 100, what: "资产负债率上限" },
  amount_min_yi: { min: 0, max: 1000, what: "成交额下限" },
  dividend_tax_pct: { min: 0, max: 50, what: "假定税率" },
  top_n: { min: 1, max: 50, int: true, what: "取前 N 只" },
  deep_cap: { min: 1, max: 200, int: true, what: "深筛上限" },
};

/** 提交前核一遍(后端也会核);返回空串表示可以提交 */
export function formError(f: StrategyForm): string {
  for (const [key, r] of Object.entries(RANGES)) {
    const gated = (key === "pe_max" && !f.pe_gate) || (key === "debt_max_pct" && !f.debt_gate);
    if (gated) continue;
    const raw = (f as unknown as Record<string, string>)[key]?.trim() ?? "";
    const v = Number(raw);
    if (raw === "" || !Number.isFinite(v) || Math.abs(v) > 1e9) return `${r.what}不是合法数字`;
    if (v < r.min || v > r.max) return `${r.what}要在 ${r.min}–${r.max} 之间`;
    if (r.int && !Number.isInteger(v)) return `${r.what}要是不超过 ${r.max} 的整数`;
  }
  for (const d of DIMS) {
    const v = Number(f.weights[d.id]?.trim());
    if (f.weights[d.id]?.trim() === "" || !Number.isFinite(v) || v < 0 || v > 100) return `${d.label}的权重要在 0–100 之间`;
  }
  if (DIMS.every((d) => Number(f.weights[d.id]) === 0)) return "打分权重不能全是 0";
  if (!f.regions.length) return "区域至少勾一个";
  return "";
}

/** 本机记住的规则:读不出、字段不对都退回默认,不让坏数据把页面弄崩 */
export function parseStoredForm(raw: string | null): StrategyForm {
  const out = defaultForm();
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (typeof v.universe === "string" && UNIVERSES.some((u) => u.id === v.universe)) out.universe = v.universe as UniverseId;
    const str = (k: string) => { if (typeof v[k] === "string") (out as unknown as Record<string, string>)[k] = (v[k] as string).slice(0, 20); };
    for (const k of ["pe_max", "div_yield_min", "spread_min_pp", "div_years_min", "payout_min_pct", "cfo_years_min", "cfo_np_min", "debt_max_pct", "amount_min_yi", "dividend_tax_pct", "top_n", "deep_cap"]) str(k);
    if (typeof v.pe_gate === "boolean") out.pe_gate = v.pe_gate;
    if (typeof v.debt_gate === "boolean") out.debt_gate = v.debt_gate;
    if (typeof v.exclude_st === "boolean") out.exclude_st = v.exclude_st;
    if (typeof v.controller_state === "boolean") out.controller_state = v.controller_state;
    if (Array.isArray(v.regions)) {
      const kept = v.regions.filter((x): x is string => typeof x === "string" && (REGIONS as readonly string[]).includes(x));
      if (kept.length) out.regions = [...new Set(kept)];
    }
    if (v.weights && typeof v.weights === "object") {
      for (const d of DIMS) {
        const w = (v.weights as Record<string, unknown>)[d.id];
        const s = typeof w === "number" && Number.isFinite(w) ? String(w) : typeof w === "string" ? w.trim() : "";
        if (s !== "" && Number.isFinite(Number(s))) out.weights[d.id] = s.slice(0, 10);
      }
    }
  } catch { /* 坏的就用默认 */ }
  return out;
}

// ────────────────────────── 策略列表(台账 strategy 种类) ──────────────────────────

/**
 * 一条存下来的策略:台账记录 → 界面形状。
 * `form` 经 parseStoredForm 归一(坏记录退回默认,不弄崩页面);`raw` 留整条记录,
 * 覆盖保存时原样交回(台账更新是整条替换)。
 */
export interface SavedStrategy {
  id: string;
  name: string;
  note?: string;
  form: StrategyForm;
  raw: Record<string, unknown>;
  updated_at: string;
}

/** 台账记录换成保存的策略;名字空 / 缺 id 的不合契约,返回 null(问题记录由 /ledger 的 issues 说明) */
export function savedStrategyFrom(rec: { id?: unknown; name?: unknown; note?: unknown; form?: unknown; updated_at?: unknown } & Record<string, unknown>): SavedStrategy | null {
  if (typeof rec.id !== "string" || !rec.id) return null;
  const name = typeof rec.name === "string" ? rec.name.trim() : "";
  if (!name) return null;
  const form = rec.form && typeof rec.form === "object" && !Array.isArray(rec.form)
    ? parseStoredForm(JSON.stringify(rec.form))
    : defaultForm();
  const note = typeof rec.note === "string" && rec.note.trim() ? rec.note : undefined;
  return { id: rec.id, name, ...(note ? { note } : {}), form, raw: { ...rec }, updated_at: typeof rec.updated_at === "string" ? rec.updated_at : "" };
}

// ────────────────────────── 从策略文档导入 ──────────────────────────

/** 后端 POST /view/strategy_screen 提取回来的规则(orchestrator/src/finance/strategy_import.ts) */
export interface StrategyRulesImport {
  rules: StrategyRules;
  /** 被钳制改过值、退回默认、丢掉未知区域的逐条中文说明;空数组 = 每一项都从文档里提出来了 */
  warnings: string[];
  extracted_at: string;
}

/** 规则里的数字 → 表单字符串:整数原样,小数最多留 4 位 */
const numText = (v: number): string => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4))));
/** 后端的小数 → 表单的百分数(0.3 → "30";0.8333 → "83.33") */
const pctText = (v: number): string => String(Number((v * 100).toFixed(2)));

/**
 * 提取回来的规则 → 表单(字段与 defaultForm 一一对应,方向与 strategyQuery 相反)。
 * 范围(universe)是页面自己的选择、规则里不带,沿用 base;两道可关的门关着时界面上不显示也不提交,
 * 这里尽量留一个能用的数字,免得重新勾上时是个空框。
 */
export function rulesToForm(rules: StrategyRules, base: StrategyForm = defaultForm()): StrategyForm {
  const d = defaultForm();
  /** 门关着时保留一个还在用的数字;空的或读不懂的就回默认 */
  const keep = (cur: string, fallback: string) => (cur.trim() !== "" && Number.isFinite(Number(cur)) ? cur : fallback);
  return {
    ...base,
    pe_gate: rules.gates.pe_max !== null,
    pe_max: rules.gates.pe_max === null ? keep(base.pe_max, d.pe_max) : numText(rules.gates.pe_max),
    debt_gate: rules.gates.debt_max !== null,
    debt_max_pct: rules.gates.debt_max === null ? keep(base.debt_max_pct, d.debt_max_pct) : pctText(rules.gates.debt_max),
    div_yield_min: numText(rules.gates.div_yield_min),
    spread_min_pp: numText(rules.gates.spread_min_pp),
    div_years_min: numText(rules.gates.div_years_min),
    payout_min_pct: pctText(rules.gates.payout_min),
    cfo_years_min: numText(rules.gates.cfo_years_min),
    cfo_np_min: numText(rules.gates.cfo_np_min),
    amount_min_yi: numText(rules.gates.amount_min_yi),
    regions: rules.gates.regions.length ? [...rules.gates.regions] : [...d.regions],
    exclude_st: rules.gates.exclude_st,
    controller_state: rules.gates.controller_state,
    weights: Object.fromEntries(DIMS.map((x) => [x.id, numText(rules.scoring.weights[x.id])])) as Record<ScoreDimId, string>,
    dividend_tax_pct: numText(rules.scoring.dividend_tax_pct),
    top_n: numText(rules.top_n),
    deep_cap: numText(rules.deep_cap),
  };
}

/** 表单 → 查询串:范围 + 规则 JSON(百分数换算成后端的小数;勾掉的门发 null) */
export function strategyQuery(f: StrategyForm, refresh = false): string {
  const n = (s: string) => Number(s.trim());
  const rules = {
    gates: {
      pe_max: f.pe_gate ? n(f.pe_max) : null,
      div_yield_min: n(f.div_yield_min),
      spread_min_pp: n(f.spread_min_pp),
      div_years_min: n(f.div_years_min),
      payout_min: n(f.payout_min_pct) / 100,
      cfo_years_min: n(f.cfo_years_min),
      cfo_np_min: n(f.cfo_np_min),
      debt_max: f.debt_gate ? n(f.debt_max_pct) / 100 : null,
      amount_min_yi: n(f.amount_min_yi),
      regions: f.regions,
      exclude_st: f.exclude_st,
      controller_state: f.controller_state,
    },
    scoring: {
      weights: Object.fromEntries(DIMS.map((d) => [d.id, n(f.weights[d.id])])),
      dividend_tax_pct: n(f.dividend_tax_pct),
    },
    top_n: n(f.top_n),
    deep_cap: n(f.deep_cap),
  };
  const q = new URLSearchParams();
  q.set("universe", f.universe);
  q.set("rules", JSON.stringify(rules));
  if (refresh) q.set("refresh", "1");
  return q.toString();
}

/**
 * 策略筛选(strategy_screen):按用户设定的策略框架筛股 —— 建池 → 负面排除 → 硬门槛 → 深度指标 → 打分排序。
 * 规则 = 内置默认(一页版策略:央国企 + 低估值 + 高股息 + 现金流质量 + 三大区域约束)加页面传来的 JSON 覆盖;
 * 每个分数都由程序算,逐项给算式,可复算。
 *
 * 🔴 不荐股:输出是门槛判定、得分与关键指标,表示「按你设的规则排第几」—— 不是买卖建议,不含目标价与择时。
 * 硬门槛缺数据与不满足分开。评分缺项时保留原权重与覆盖率。
 * 🔴 取不到的写原因,不显示成 0;成交额为 0 记缺数据(开盘前 / 停牌),不判成流动性不足。
 *
 * 口径(写进结果的 calibers,逐行显示):
 * - 地区是代理口径:主营构成「按地区」的收入占比最高区域映射三大区域(注册地没有 A 股端点);
 *   只给大区名时按 华北≈京津冀、华东≈长三角、华南≈珠三角 的宽口径映射。
 * - 实控人门槛读取披露的实际控制人名单，仅对有证据的主体判定性质。
 * - 流动性用当天成交额(盘中会变);日均成交额没有现成的批量端点。
 * - 非标审计、资金占用、违规担保、妖股高位放量没有数据源:进季度复核清单人工核对,不进硬门槛。
 * - 改革 / 市值管理催化缺少数据源，默认权重为零，原策略配置保留。
 *
 * 两层取数:①批量行情(每 50 只一批)做 ST / 成交额 / 市盈率门槛;②活下来的逐只深筛
 * (分红送转、现金流量表、利润表、资产负债表、主营构成、十大流通股东,每只 6 个端点),deep_cap 限只数。
 * 基准:中债国债收益率曲线(10 年)一次,利差 = 税后股息率 − 10 年国债。
 */
import { fetchEndpoint, ServiceError, type ServiceContext } from "../service.ts";
import { UNIVERSES, fetchQuoteRows, isStName, resolveUniverse, tidyName, type QuoteRow, type UniverseInfo } from "./candidates.ts";
import { failedNote, pool, rowsOf } from "./schedule.ts";

// ────────────────────────── 规则 ──────────────────────────

export interface StrategyGates {
  /** 市盈率(TTM)上限;null = 不设这道门(亏损的市盈率是负数,算不满足) */
  pe_max: number | null;
  /** 税前股息率(TTM)下限,% */
  div_yield_min: number;
  /** 税后股息率 − 10 年国债 下限,百分点 */
  spread_min_pp: number;
  /** 连续分红年数下限(按报告期年度数) */
  div_years_min: number;
  /** 分红率下限(最近年度每股分红 ÷ 最近年度基本每股收益,0–1 的小数) */
  payout_min: number;
  /** 经营现金流为正的年数下限(近 N 个年报期) */
  cfo_years_min: number;
  /** 经营现金流 / 净利润 下限(最近年度) */
  cfo_np_min: number;
  /** 资产负债率上限(0–1);null = 只展示不设门 */
  debt_max: number | null;
  /** 成交额下限(亿元,当天口径) */
  amount_min_yi: number;
  /** 允许的主要收入区域 */
  regions: string[];
  /** 排除 ST / *ST / 退市整理 */
  exclude_st: boolean;
  /** 是否要求已核验的实际控制人为国资。 */
  controller_state: boolean;
}

export type ScoreDimId = "spread" | "valuation" | "dividend" | "cashflow" | "reform" | "region_liquidity";

export interface StrategyScoring {
  weights: Record<ScoreDimId, number>;
  /** 税后股息率的假定税率,%(持股 1 个月至 1 年的红利税档;持股超 1 年为 0,可自行改) */
  dividend_tax_pct: number;
}

export interface StrategyRules {
  gates: StrategyGates;
  scoring: StrategyScoring;
  /** 排序后取前 N 只 */
  top_n: number;
  /** 深筛只数上限(每只 6 个端点);超出的只记缺数据并写进缺口 */
  deep_cap: number;
}

export const DEFAULT_RULES: StrategyRules = {
  gates: { pe_max: 15, div_yield_min: 4, spread_min_pp: 1.5, div_years_min: 3, payout_min: 0.3, cfo_years_min: 3, cfo_np_min: 0.8, debt_max: null, amount_min_yi: 0.5, regions: ["京津冀", "长三角", "珠三角"], exclude_st: true, controller_state: true },
  scoring: { weights: { spread: 25, valuation: 20, dividend: 20, cashflow: 15, reform: 0, region_liquidity: 10 }, dividend_tax_pct: 10 },
  top_n: 15,
  deep_cap: 60,
};

const REGION_IDS = ["京津冀", "长三角", "珠三角"] as const;
const LIMIT = 1e9;
const DEEP_CONCURRENCY = 4;

/** 查询串里的 JSON 规则 → 完整规则:缺的字段用默认;数字越界、结构不对直接报错(规则是用户写的,坏了要响亮) */
export function parseStrategyRules(raw: string | undefined): StrategyRules {
  if (raw === undefined || raw.trim() === "") return structuredClone(DEFAULT_RULES);
  let v: unknown;
  try { v = JSON.parse(raw); } catch { throw new ServiceError("bad_query", "规则不是合法 JSON"); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ServiceError("bad_query", "规则是一个 JSON 对象");
  const o = v as Record<string, unknown>;
  const g = (o.gates && typeof o.gates === "object" ? o.gates : {}) as Record<string, unknown>;
  const s = (o.scoring && typeof o.scoring === "object" ? o.scoring : {}) as Record<string, unknown>;
  const w = (s.weights && typeof s.weights === "object" ? s.weights : {}) as Record<string, unknown>;
  const d = structuredClone(DEFAULT_RULES);

  const num = (rec: Record<string, unknown>, key: string, what: string, min: number, max: number, cur: number | null): number | null => {
    const raw2 = rec[key];
    if (raw2 === undefined || raw2 === null || raw2 === "") return cur;
    const n = typeof raw2 === "number" ? raw2 : Number(String(raw2));
    if (!Number.isFinite(n) || Math.abs(n) > LIMIT) throw new ServiceError("bad_query", `${what}不是合法数字`);
    if (n < min || n > max) throw new ServiceError("bad_query", `${what}要在 ${min}–${max} 之间:${raw2}`);
    return n;
  };
  const numOrNull = (rec: Record<string, unknown>, key: string, what: string, min: number, max: number, cur: number | null): number | null => {
    const raw2 = rec[key];
    if (raw2 === undefined || raw2 === "") return cur;
    if (raw2 === null) return null;
    const n = typeof raw2 === "number" ? raw2 : Number(String(raw2));
    if (!Number.isFinite(n) || n < min || n > max) throw new ServiceError("bad_query", `${what}要是 ${min}–${max} 的小数或 null:${String(raw2).slice(0, 20)}`);
    return n;
  };
  const bool = (rec: Record<string, unknown>, key: string, cur: boolean) => (typeof rec[key] === "boolean" ? (rec[key] as boolean) : cur);
  const int = (rec: Record<string, unknown>, key: string, what: string, min: number, max: number, cur: number) => {
    const n = num(rec, key, what, min, max, cur);
    if (n === null || !Number.isInteger(n)) throw new ServiceError("bad_query", `${what}要是不超过 ${max} 的整数`);
    return n;
  };

  d.gates.pe_max = numOrNull(g, "pe_max", "市盈率上限", 0.5, 200, d.gates.pe_max);
  d.gates.div_yield_min = num(g, "div_yield_min", "股息率下限", 0, 100, d.gates.div_yield_min)!;
  d.gates.spread_min_pp = num(g, "spread_min_pp", "利差下限", -10, 100, d.gates.spread_min_pp)!;
  d.gates.div_years_min = int(g, "div_years_min", "连续分红年数", 0, 50, d.gates.div_years_min);
  d.gates.payout_min = num(g, "payout_min", "分红率下限", 0, 5, d.gates.payout_min)!;
  d.gates.cfo_years_min = int(g, "cfo_years_min", "经营现金流年数", 0, 50, d.gates.cfo_years_min);
  d.gates.cfo_np_min = num(g, "cfo_np_min", "现金流 / 净利润下限", -10, 100, d.gates.cfo_np_min)!;
  d.gates.debt_max = numOrNull(g, "debt_max", "资产负债率上限", 0, 1, d.gates.debt_max);
  d.gates.amount_min_yi = num(g, "amount_min_yi", "成交额下限", 0, 1000, d.gates.amount_min_yi)!;
  if (Array.isArray(g.regions)) {
    const kept = g.regions.filter((r): r is string => typeof r === "string" && (REGION_IDS as readonly string[]).includes(r));
    if (kept.length || !g.regions.length) d.gates.regions = [...new Set(kept)];
    else if (g.regions.length) throw new ServiceError("bad_query", `区域只认:${REGION_IDS.join(" / ")}`);
  }
  d.gates.exclude_st = bool(g, "exclude_st", d.gates.exclude_st);
  d.gates.controller_state = bool(g, "controller_state", d.gates.controller_state);
  for (const id of Object.keys(d.scoring.weights) as ScoreDimId[]) d.scoring.weights[id] = num(w, id, `权重 ${id}`, 0, 100, d.scoring.weights[id])!;
  if (Object.values(d.scoring.weights).every((x) => x === 0)) throw new ServiceError("bad_query", "打分权重不能全是 0");
  d.scoring.dividend_tax_pct = num(s, "dividend_tax_pct", "假定税率", 0, 50, d.scoring.dividend_tax_pct)!;
  d.top_n = int(o, "top_n", "取前 N 只", 1, 50, d.top_n);
  d.deep_cap = int(o, "deep_cap", "深筛上限", 1, 200, d.deep_cap);
  return d;
}

// ────────────────────────── 静态口径文本 ──────────────────────────

export const CALIBERS = [
  "地区是代理口径:主营构成「按地区」的收入占比最高区域映射三大区域(注册地没有 A 股端点);只给大区名时按 华北≈京津冀、华东≈长三角、华南≈珠三角 的宽口径映射。",
  "实控人依据东财 F10 的实际控制人名单和可核验的主体性质判断。名单缺失或主体性质待核实时，保留为缺数据。",
  "流动性用当天成交额(盘中会变);日均成交额没有现成的批量端点。",
  "股息率(TTM,税前)= 近 12 个月除权除息的每股现金分红 ÷ 现价;税后 = 税前 ×(1 − 假定税率);利差 = 税后股息率 − 10 年期国债收益率。",
  "分红率 = 最近分红年度的每股现金分红 ÷ 该年度基本每股收益;连续分红年数按报告期年度数,从最近一个有分红的年度往前数。",
  "经营现金流 / 净利润、资产负债率用最近年报期(新浪财报三表,报告期累计值);资产负债率取最近一期时点数。",
  "非标审计、资金占用、违规担保、妖股高位放量没有数据源:进季度复核清单人工核对,不进硬门槛。",
  "改革与市值管理催化暂缺数据源，默认权重为 0。启用该维度后按部分得分展示。",
  "门槛上的「还差」是确定性反推(价格上限、所需每股分红、所需现金流等,由已取到的分红 / 每股收益 / 净利润 / 基准算),不是预测;行级「参考口径」(年度股息率、季度累计现金流比、亏损年说明)只作复核参考,不替代门槛判定;门槛只认观察到的数据,缺数据写原因、不显示成 0。",
];

export const REVIEW_CHECKLIST = [
  "分红逻辑坏没坏:分红率、分红承诺、自由现金流覆盖是否变化?",
  "现金流有没有恶化:经营现金流是否持续低于净利润、应收账款是否异常扩张?",
  "估值修复逻辑还在不在:PB / PE 历史分位、国企改革或市值管理催化是否兑现或推迟?",
  "地区约束是否仍满足:注册地 / 核心资产是否变化,是否被并购重组改变区域属性?",
  "风险警示有没有新增:ST / *ST、非标审计、资金占用、违规担保、面值退市风险?",
];

export const RISKS = [
  "地区集中风险:三大区域内部也可能集中在地产链、城投、外贸、钢铁等同一宏观变量上,需行业分散。",
  "高股息可能是「跌出来的」:股息率高不等于分红可持续,必须用现金流和分红率复核。",
  "利率比价会变:10 年期国债收益率回升时,高股息相对债券的性价比收敛,比价不是永久锚。",
  "国企改革是催化不是保证:整合预期可能推迟或落空,不能为重组传闻支付过高溢价。",
  "地区限定会漏掉好公司:主动放弃一部分机会,换取熟悉区域和风险可控,需接受。",
];

export const ETF_NOTE = "ETF 只作辅助工具,用于分散化持有央企高股息资产,不宣称满足地区约束:A 股央企红利类(如 561580)无税无汇率;港股通类(513920 / 513910)要接受 20% 红利税、汇率与流动性风险。不要因为名字里有「央企红利」就认为符合地区策略。";

export const FRAMING = "结果是按你设定的策略框架做的门槛判定、得分与关键指标,供逐项复核;不是买卖建议,不含目标价与择时。单只权重与行业分散由你自己把关(策略框架建议单只 ≤ 10–15%、行业覆盖 ≥ 3–4 个)。";

// ────────────────────────── 指标与结果类型 ──────────────────────────

/** 一只的全部读数:行情层 + 深筛层 + 基准。null = 缺数据(不算 0) */
export interface StockIndicators {
  name: string;
  price: number | null;
  pe_ttm: number | null;
  pb: number | null;
  market_cap_yi: number | null;
  /** 当天成交额,亿元(万元 ÷ 1e4) */
  amount_yi: number | null;
  turnover_pct: number | null;
  /** 简称里的 ST / *ST / 退市整理标记;没取到简称 = null */
  st: boolean | null;
  halted: boolean | null;
  /** 近 12 个月除权除息的每股现金分红,元;从没分红 = 0;没取到 = null */
  div_dps_ttm: number | null;
  /** 税前股息率(TTM),% */
  div_yield_ttm: number | null;
  div_yield_after_tax: number | null;
  /** 税后 − 10 年国债,百分点 */
  spread_pp: number | null;
  /** 连续分红年数(报告期年度) */
  div_years: number | null;
  /** 最近分红年度 每股分红 ÷ 每股收益 */
  payout: number | null;
  /** 最近分红年度的每股分红,元(分红率分子);没有分红行 = 0;分红历史没取到 = null */
  div_dps_fy: number | null;
  /** 最近分红年度(YYYY),分红率的参照期;没有分红行 = null */
  div_fy: string | null;
  /** 分红率参照期的基本每股收益,元;没取到 = null */
  eps_fy: number | null;
  /** 最近年报期归母净利润,元;没取到 = null */
  np_latest: number | null;
  /** 最近年报期经营现金流,元;没取到 = null */
  cfo_latest: number | null;
  /** 现金流量表取到的年报期个数 */
  annual_periods: number;
  /** 最近报告期(含中报 / 季报,累计口径)经营现金流 ÷ 归母净利润 —— 参考口径,不替代年报门槛 */
  cfo_np_q: number | null;
  /** cfo_np_q 对应的报告期 */
  cfo_np_q_period: string | null;
  /** 10 年国债收益率(%),利差门槛的基准;没取到 = null */
  bond_10y: number | null;
  /** 近 N 个年报期中经营现金流为正的年数;年报期不足 = null */
  cfo_years: number | null;
  /** 最近年度 经营现金流 ÷ 归母净利润 */
  cfo_np: number | null;
  /** 总负债 ÷ 总资产(最近一期) */
  debt_ratio: number | null;
  top_region: string | null;
  top_region_share: number | null;
  /** 收入占比最高的区域映射到允许区域 */
  region_hit: boolean | null;
  /** 实际控制人名称。 */
  controller_nature: string | null;
  controller_reference?: string;
  /** 国有 → true;自然人 / 外资 → false;解析不出 → null */
  controller_state: boolean | null;
}

export type CheckState = "met" | "unmet" | "missing";

/** need = 「要满足还差什么」的确定性反推(价格上限 / 所需每股分红 / 所需现金流等,由已取到的数算);只在有不满足时给;不是预测 */
export interface StrategyGate { id: string; label: string; state: CheckState; shown: string; value: number | null; source: string; need?: string; source_url?: string }
export interface StrategyScore { id: ScoreDimId; label: string; weight: number; score: number | null; formula: string; shown: string }

export interface StrategyRow {
  symbol: string;
  name: string;
  verdict: CheckState;
  /** 深筛跑没跑(没跑的:行情层门槛照判,深度门槛与维度记缺数据) */
  deep: boolean;
  deep_status: "evaluated" | "skipped_limit" | "not_eligible";
  score_coverage_pct: number;
  gates: StrategyGate[];
  scores: StrategyScore[];
  /** 评分完整时按启用权重归一到 100。 */
  total: number | null;
  total_shown: string;
  missing_dims: string[];
  /** 标注出来的参考口径(年度股息率、季度累计现金流比等):门槛算不出 / 为 0 时给复核参考,不替代门槛判定,不是预测 */
  refs: string[];
  ind: StockIndicators;
}

export interface StrategyScreenResult {
  universe: UniverseInfo;
  rules: StrategyRules;
  benchmark: { bond_10y: number | null; as_of: string | null; source: string };
  deep: { cap: number; attempted: number; done: number; truncated: boolean };
  rows: StrategyRow[];
  counts: Record<CheckState, number>;
  /** 全部门槛满足的,按总分取前 top_n 的代码 */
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

// ────────────────────────── 纯计算 ──────────────────────────

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
const fmt = (v: number, digits = 2) => Number.isInteger(v) ? String(v) : v.toFixed(digits);

/** 区域名 → 三大区域。省级名直接映射;只有大区名时按宽口径(华北≈京津冀、华东≈长三角、华南≈珠三角) */
export function regionClusterOf(name: string): string | null {
  const n = name.trim();
  if (!n) return null;
  const provinces: [string, string][] = [["北京", "京津冀"], ["天津", "京津冀"], ["河北", "京津冀"], ["上海", "长三角"], ["江苏", "长三角"], ["浙江", "长三角"], ["安徽", "长三角"], ["广东", "珠三角"]];
  for (const [prov, cluster] of provinces) if (n.includes(prov)) return cluster;
  const broad: [string, string][] = [["华北", "京津冀"], ["华东", "长三角"], ["华南", "珠三角"]];
  for (const [b, cluster] of broad) if (n.includes(b)) return cluster;
  return null;
}

// These filing references are usable only while the current feed still gives the same controller.
const VERIFIED_NATURAL_CONTROLLERS: Readonly<Record<string, { name: string; url: string }>> = {
  "000672": { name: "俞锋", url: "https://disc.static.szse.cn/disc/disk03/finalpage/2026-08-24/a12ae83b-2f18-47b0-8c79-a434aec51701.PDF#page=51" },
  "000690": { name: "叶华能", url: "https://static.cninfo.com.cn/finalpage/2026-01-08/1224923068.PDF#page=1" },
};

export function controllerStateOf(names: readonly string[], symbol?: string): { state: boolean | null; reference?: string } {
  const verified = symbol ? VERIFIED_NATURAL_CONTROLLERS[symbol] : undefined;
  if (names.length === 1 && verified && names[0] === verified.name) return { state: false, reference: verified.url };
  const government = /^(?:(?:国务院|[一-龥]{2,24}(?:省|市|区|县|自治区))(?:(?:人民)?政府)?(?:国有资产监督管理委员会|国资委)|国务院)$/;
  return { state: names.length && names.every((name) => government.test(name)) ? true : null };
}

export const verdictOfGates = (gates: StrategyGate[]): CheckState =>
  gates.some((g) => g.state === "unmet") ? "unmet" : gates.some((g) => g.state === "missing") ? "missing" : "met";

const pct = (v: number) => `${fmt(v)}%`;
const pp = (v: number) => `${fmt(v)} 个百分点`;

/** 硬门槛逐条判定:有一条不满足就排除;没有不满足但有缺数据的单独一组(与候选池同一纪律) */
export function gatesOf(ind: StockIndicators, rules: StrategyRules): StrategyGate[] {
  const g = rules.gates;
  const out: StrategyGate[] = [];
  const QUOTE_SRC = "腾讯批量行情";
  if (g.exclude_st) {
    out.push(ind.st === null
      ? { id: "st", label: "负面排除:ST / *ST / 退市整理", state: "missing", shown: "没取到简称", value: null, source: QUOTE_SRC }
      : { id: "st", label: "负面排除:ST / *ST / 退市整理", state: ind.st ? "unmet" : "met", shown: ind.st ? `简称是「${tidyName(ind.name)}」` : "不是 ST", value: ind.st ? 1 : 0, source: `${QUOTE_SRC}里的证券简称` });
  }
  // 成交额:0 是「还没有成交」(开盘前 / 停牌),不是流动性不足 —— 记缺数据
  const amtLabel = `流动性:当天成交额 ≥ ${fmt(g.amount_min_yi)} 亿元`;
  out.push(ind.amount_yi === null
    ? { id: "amount", label: amtLabel, state: "missing", shown: "没取到行情", value: null, source: QUOTE_SRC }
    : ind.amount_yi === 0
      ? { id: "amount", label: amtLabel, state: "missing", shown: "当天没有成交(停牌或开盘前)", value: 0, source: QUOTE_SRC }
      : { id: "amount", label: amtLabel, state: ind.amount_yi >= g.amount_min_yi ? "met" : "unmet", shown: `当天 ${fmt(ind.amount_yi)} 亿元`, value: ind.amount_yi, source: QUOTE_SRC });
  if (g.pe_max !== null) {
    const label = `估值:市盈率(TTM) ≤ ${fmt(g.pe_max)} 倍`;
    out.push(ind.pe_ttm === null
      ? { id: "pe", label, state: "missing", shown: "没取到市盈率", value: null, source: QUOTE_SRC }
      : ind.pe_ttm <= 0
        ? { id: "pe", label, state: "unmet", shown: `${fmt(ind.pe_ttm)} 倍(亏损)`, value: ind.pe_ttm, source: QUOTE_SRC }
        : { id: "pe", label, state: ind.pe_ttm <= g.pe_max ? "met" : "unmet", shown: `${fmt(ind.pe_ttm)} 倍`, value: ind.pe_ttm, source: QUOTE_SRC,
            need: ind.pe_ttm > g.pe_max && ind.price !== null && ind.price > 0
              ? `反推:市盈率要降到 ≤ ${fmt(g.pe_max)} 倍,相当于价格 ≤ ${fmt((ind.price * g.pe_max) / ind.pe_ttm)} 元(按当前盈利算)` : undefined });
  }
  const DIV_SRC = "东财分红送转历史 + 腾讯行情";
  const yieldLabel = `分红:税前股息率(TTM) ≥ ${pct(g.div_yield_min)}`;
  out.push(ind.div_yield_ttm === null
    ? { id: "div_yield", label: yieldLabel, state: "missing", shown: divMissShown(ind), value: null, source: DIV_SRC }
    : { id: "div_yield", label: yieldLabel, state: ind.div_yield_ttm >= g.div_yield_min ? "met" : "unmet",
        shown: ind.div_dps_ttm === 0 ? "0%(近 12 个月没有除息日)" : pct(ind.div_yield_ttm), value: ind.div_yield_ttm, source: DIV_SRC,
        need: ind.div_yield_ttm < g.div_yield_min && ind.price !== null && ind.price > 0
          ? ind.div_dps_ttm !== null && ind.div_dps_ttm > 0
            ? `反推:按每股分红 ${fmt(ind.div_dps_ttm)} 元,价格要落到 ≤ ${fmt((ind.div_dps_ttm * 100) / g.div_yield_min)} 元才够 ${pct(g.div_yield_min)}`
            : `反推:按现价 ${fmt(ind.price)} 元,每股分红要到 ≥ ${fmt((ind.price * g.div_yield_min) / 100)} 元` : undefined });
  const SPREAD_SRC = "东财分红送转 + 中债国债收益率曲线";
  const spreadLabel = `分红:税后利差(− 10 年国债) ≥ ${pp(g.spread_min_pp)}`;
  out.push(ind.spread_pp === null
    ? { id: "spread", label: spreadLabel, state: "missing", shown: spreadMissShown(ind), value: null, source: SPREAD_SRC }
    : { id: "spread", label: spreadLabel, state: ind.spread_pp >= g.spread_min_pp ? "met" : "unmet", shown: `税后 ${pct(ind.div_yield_after_tax!)} − 10 年国债 → 利差 ${pp(ind.spread_pp)}`, value: ind.spread_pp, source: SPREAD_SRC,
        need: ind.spread_pp < g.spread_min_pp && ind.div_dps_ttm !== null && ind.div_dps_ttm > 0 && ind.bond_10y !== null && ind.bond_10y + g.spread_min_pp > 0
          ? `反推:税后股息率要到 ≥ ${pct(ind.bond_10y + g.spread_min_pp)};按每股分红 ${fmt(ind.div_dps_ttm)} 元、假定税率 ${fmt(rules.scoring.dividend_tax_pct)}%,价格要落到 ≤ ${fmt((ind.div_dps_ttm * 100 * (1 - rules.scoring.dividend_tax_pct / 100)) / (ind.bond_10y + g.spread_min_pp))} 元` : undefined });
  const yearsLabel = `分红可持续:连续分红 ≥ ${g.div_years_min} 年`;
  out.push(ind.div_years === null
    ? { id: "div_years", label: yearsLabel, state: "missing", shown: "分红历史没取到", value: null, source: DIV_SRC }
    : { id: "div_years", label: yearsLabel, state: ind.div_years >= g.div_years_min ? "met" : "unmet",
        shown: ind.div_years === 0 ? "从没分过现金红利" : `连续 ${ind.div_years} 年`, value: ind.div_years, source: DIV_SRC,
        need: ind.div_years < g.div_years_min ? `还要连续分红 ${g.div_years_min - ind.div_years} 年` : undefined });
  const PAYOUT_SRC = "东财分红送转 + 新浪利润表";
  const payoutLabel = `分红可持续:年度分红率 ≥ ${pct(g.payout_min * 100)}`;
  out.push(ind.payout === null
    ? { id: "payout", label: payoutLabel, state: "missing", shown: payoutMissShown(ind), value: null, source: PAYOUT_SRC }
    : { id: "payout", label: payoutLabel, state: ind.payout >= g.payout_min ? "met" : "unmet", shown: `${pct(ind.payout * 100)}${ind.div_fy ? `（${ind.div_fy} 年度）` : ""}`, value: ind.payout, source: PAYOUT_SRC,
        need: ind.payout < g.payout_min && ind.eps_fy !== null && ind.eps_fy > 0
          ? `反推:按每股收益 ${fmt(ind.eps_fy)} 元,每股分红要到 ≥ ${fmt(g.payout_min * ind.eps_fy)} 元` : undefined });
  const CFO_SRC = "新浪财报三表(现金流 / 利润)";
  const cfoYearsLabel = `现金流:近 ${g.cfo_years_min} 个年报期经营现金流为正`;
  out.push(ind.cfo_years === null
    ? { id: "cfo_years", label: cfoYearsLabel, state: "missing", shown: ind.annual_periods === 0 ? "现金流量表没取到(可重取)" : `只取到 ${ind.annual_periods} 个年报期(门槛 ${g.cfo_years_min} 期)`, value: null, source: CFO_SRC }
    : { id: "cfo_years", label: cfoYearsLabel, state: ind.cfo_years >= g.cfo_years_min ? "met" : "unmet", shown: `${ind.cfo_years} / ${g.cfo_years_min} 年为正`, value: ind.cfo_years, source: CFO_SRC,
        need: ind.cfo_years < g.cfo_years_min ? `还要 ${g.cfo_years_min - ind.cfo_years} 个年报期经营现金流为正` : undefined });
  const cfoNpLabel = `现金流:经营现金流 / 净利润 ≥ ${fmt(g.cfo_np_min)}`;
  out.push(ind.np_latest !== null && ind.np_latest <= 0
    ? { id: "cfo_np", label: cfoNpLabel, state: "unmet", shown: "最近年度归母净利润非正，现金流与盈利的比值不适用", value: null, source: CFO_SRC }
    : ind.cfo_np === null
    ? { id: "cfo_np", label: cfoNpLabel, state: "missing", shown: "最近年度净利润或经营现金流没取到", value: null, source: CFO_SRC }
    : { id: "cfo_np", label: cfoNpLabel, state: ind.cfo_np >= g.cfo_np_min ? "met" : "unmet", shown: `${fmt(ind.cfo_np)}(最近年度)`, value: ind.cfo_np, source: CFO_SRC,
        need: ind.cfo_np < g.cfo_np_min && ind.np_latest !== null && ind.np_latest > 0
          ? `反推:按最近年度归母净利润 ${fmt(ind.np_latest / 1e8, 1)} 亿,经营现金流要到 ≥ ${fmt((ind.np_latest * g.cfo_np_min) / 1e8, 1)} 亿` : undefined });
  if (g.debt_max !== null) {
    const label = `负债:资产负债率 ≤ ${pct(g.debt_max * 100)}`;
    out.push(ind.debt_ratio === null
      ? { id: "debt", label, state: "missing", shown: "资产负债表没取到", value: null, source: "新浪资产负债表" }
      : { id: "debt", label, state: ind.debt_ratio <= g.debt_max ? "met" : "unmet", shown: pct(ind.debt_ratio * 100), value: ind.debt_ratio, source: "新浪资产负债表" });
  }
  if (g.regions.length) {
    const label = `地区:主要收入区域在 ${g.regions.join(" / ")}`;
    out.push(ind.region_hit === null
      ? { id: "region", label, state: "missing", shown: "主营构成(按地区)没取到", value: null, source: "东财主营构成" }
      : { id: "region", label, state: ind.region_hit ? "met" : "unmet", shown: ind.top_region ? `收入占比最高:${ind.top_region}${ind.top_region_share !== null ? `(${pct(ind.top_region_share * 100)})` : ""}` : "没有地区行", value: ind.region_hit ? 1 : 0, source: "东财主营构成(按地区)",
          need: !ind.region_hit && ind.top_region ? `收入占比最高的是 ${ind.top_region};门槛要收入集中在 ${g.regions.join(" / ")}` : undefined });
  }
  if (g.controller_state) {
    const label = "实控人为国资";
    const source = ind.controller_reference ? "东财 F10 实控人名单与公司公告" : "东财 F10 实际控制人名单";
    out.unshift(ind.controller_state === null
      ? { id: "controller", label, state: "missing", shown: ind.controller_nature ? `实际控制人 ${ind.controller_nature}，主体性质待核实` : "未取到可核对的实控人名单", value: null, source }
      : { id: "controller", label, state: ind.controller_state ? "met" : "unmet", shown: `${ind.controller_nature ?? ""}（${ind.controller_state ? "国资机构" : "自然人"}）`, value: ind.controller_state ? 1 : 0, source, source_url: ind.controller_reference });
  }
  return out;
}

function divMissShown(ind: StockIndicators): string {
  if (ind.div_dps_ttm === null) return "分红历史没取到";
  if (ind.price === null || ind.price === 0) return "没取到现价,股息率算不出来";
  return "缺";
}
function spreadMissShown(ind: StockIndicators): string {
  return ind.div_yield_ttm === null ? "股息率没算出来" : "10 年国债收益率没取到";
}
/** 分红率算不出来的原因分开写:没分红、亏损年、每股收益没取到是三种不同的事 */
function payoutMissShown(ind: StockIndicators): string {
  if (ind.div_dps_fy === null) return "分红历史没取到";
  if (ind.div_dps_fy === 0) return "最近分红年度没有分红";
  if (ind.eps_fy === null) return `年度 ${ind.div_fy ?? "?"} 的每股收益没取到`;
  if (ind.eps_fy <= 0) return `年度 ${ind.div_fy} 每股收益 ${fmt(ind.eps_fy)} 元(≤ 0),分红率算不出来`;
  return "分红率算不出来(缺每股收益或分红)";
}

/**
 * 行级参考口径:门槛算不出 / 为 0 时,用已取到的数据算一个复核参考(年度股息率、季度累计现金流比、亏损年说明)。
 * 全部标注「参考口径」,不替代门槛判定,不是预测 —— 门槛只认观察到的数据。
 */
export function refsOf(ind: StockIndicators, rules: StrategyRules, now: Date): string[] {
  const out: string[] = [];
  // 分红类参考只认近 3 个年度里的分红:上一次分红在几十年前的股票,「年度口径股息率」是噪音不是参考
  const recentFy = ind.div_fy !== null && Number(ind.div_fy) >= now.getUTCFullYear() - 3;
  if (ind.div_yield_ttm === 0 && recentFy && ind.div_dps_fy !== null && ind.div_dps_fy > 0 && ind.price !== null && ind.price > 0) {
    out.push(`参考口径:近 12 个月没有除息日(TTM 分红 0),但 ${ind.div_fy ?? "?"} 年度每股分红 ${fmt(ind.div_dps_fy)} 元 → 按现价 ${fmt(ind.price)} 元年度口径股息率约 ${pct((ind.div_dps_fy / ind.price) * 100)}(复核参考,不替代 TTM 门槛)`);
  }
  if (ind.payout === null && recentFy && ind.eps_fy !== null && ind.eps_fy <= 0 && ind.div_dps_fy !== null && ind.div_dps_fy > 0) {
    out.push(`参考口径:${ind.div_fy ?? "?"} 年度每股收益 ${fmt(ind.eps_fy)} 元(亏损),分红率算不出来;每股收益转正后按同口径再判(该年每股分红 ÷ 该年每股收益 ≥ ${pct(rules.gates.payout_min * 100)})`);
  }
  if ((ind.cfo_years === null || ind.cfo_np === null) && ind.cfo_np_q !== null && ind.cfo_np_q_period) {
    out.push(`参考口径:年报期只取到 ${ind.annual_periods} 个;最近报告期 ${ind.cfo_np_q_period}(累计口径)经营现金流 ÷ 归母净利润 = ${fmt(ind.cfo_np_q)}(复核参考,不替代年报门槛)`);
  }
  return out;
}

const DIM_LABELS: Record<ScoreDimId, string> = {
  spread: "股息率与国债利差",
  valuation: "估值",
  dividend: "分红可持续性",
  cashflow: "现金流质量",
  reform: "改革与市值管理催化",
  region_liquidity: "地区与流动性",
};

const mkScore = (id: ScoreDimId, weight: number, score: number | null, formula: string, shown: string): StrategyScore =>
  ({ id, label: DIM_LABELS[id], weight, score, formula, shown });

/**
 * 每个维度给出算式。缺数据的维度 score = null。
 * 利差:25 × min(利差 / 2.0, 1);估值:PB ≤ 1 与 PE ≤ 15 各半分,超出按距离折;
 * 分红可持续:年数与分红率各半分;现金流:年数与现金流 / 净利润各半分;
 * 改革催化:没有数据源,恒缺;地区与流动性:区域命中半分 + 成交额 5 × min(当天成交额 / 2 亿, 1) 半分。
 */
export function scoresOf(ind: StockIndicators, rules: StrategyRules): StrategyScore[] {
  const w = rules.scoring.weights;
  const g = rules.gates;
  const out: StrategyScore[] = [];

  if (ind.spread_pp === null) out.push(mkScore("spread", w.spread, null, `${w.spread} × min(利差 / 2.0, 1)`, `缺:${spreadMissShown(ind)}`));
  else {
    const s = w.spread * clamp01(ind.spread_pp / 2.0);
    out.push(mkScore("spread", w.spread, s, `${w.spread} × min(${fmt(ind.spread_pp)} / 2.0, 1)`, `${fmt(s, 1)} 分`));
  }

  if (ind.pb === null || ind.pe_ttm === null) out.push(mkScore("valuation", w.valuation, null, `PB、PE 各 ${w.valuation / 2} 分`, "缺:市盈率或市净率没取到"));
  else {
    const half = w.valuation / 2;
    const pbPart = ind.pb <= 1 ? half : half * clamp01((2 - ind.pb) / 1);
    const pePart = ind.pe_ttm <= 0 ? 0 : ind.pe_ttm <= 15 ? half : half * clamp01((25 - ind.pe_ttm) / 10);
    out.push(mkScore("valuation", w.valuation, pbPart + pePart,
      `PB ${fmt(ind.pb)} ≤ 1 → ${fmt(pbPart, 1)};PE ${fmt(ind.pe_ttm)} ≤ 15 → ${fmt(pePart, 1)}(超出按距离折)`,
      `${fmt(pbPart + pePart, 1)} 分`));
  }

  if (ind.div_years === null || ind.payout === null) out.push(mkScore("dividend", w.dividend, null, `年数、分红率各 ${w.dividend / 2} 分`, "缺:连续年数或分红率算不出来"));
  else {
    const half = w.dividend / 2;
    const yPart = half * clamp01(ind.div_years / Math.max(1, g.div_years_min));
    const pPart = ind.payout >= g.payout_min ? half : half * clamp01(ind.payout / Math.max(1e-9, g.payout_min));
    out.push(mkScore("dividend", w.dividend, yPart + pPart,
      `连续 ${ind.div_years} 年 / 门槛 ${g.div_years_min} 年 → ${fmt(yPart, 1)};分红率 ${pct(ind.payout * 100)} / 门槛 ${pct(g.payout_min * 100)} → ${fmt(pPart, 1)}`,
      `${fmt(yPart + pPart, 1)} 分`));
  }

  if (ind.cfo_years === null || ind.cfo_np === null) out.push(mkScore("cashflow", w.cashflow, null, `年数、现金流 / 净利润各 ${w.cashflow / 2} 分`, "缺:年报期不足或净利润没取到"));
  else {
    const half = w.cashflow / 2;
    const yPart = half * clamp01(ind.cfo_years / Math.max(1, g.cfo_years_min));
    const nPart = ind.cfo_np >= g.cfo_np_min ? half : half * clamp01(ind.cfo_np / Math.max(1e-9, g.cfo_np_min));
    out.push(mkScore("cashflow", w.cashflow, yPart + nPart,
      `经营现金流为正 ${ind.cfo_years} / ${g.cfo_years_min} 年 → ${fmt(yPart, 1)};现金流 / 净利润 ${fmt(ind.cfo_np)} / 门槛 ${fmt(g.cfo_np_min)} → ${fmt(nPart, 1)}`,
      `${fmt(yPart + nPart, 1)} 分`));
  }

  out.push(mkScore("reform", w.reform, null, `${w.reform} 分(国企改革成分 / 回购增持 / 整合预期)`, `缺:没有数据源,这一轮不计分`));

  if (!g.regions.length) {
    const score = ind.amount_yi === null ? null : w.region_liquidity * clamp01(ind.amount_yi / 2);
    out.push({ ...mkScore("region_liquidity", w.region_liquidity, score, `${w.region_liquidity} × min(成交额亿元 / 2, 1)`,
      score === null ? "缺:成交额没取到" : `${fmt(score, 1)} 分`), label: "流动性" });
  } else if (ind.region_hit === null || ind.amount_yi === null) out.push(mkScore("region_liquidity", w.region_liquidity, null, `区域命中 ${w.region_liquidity / 2} 分 + 成交额半分`, "缺:主营构成(按地区)或行情没取到"));
  else {
    const half = w.region_liquidity / 2;
    const rPart = ind.region_hit ? half : 0;
    const lPart = half * clamp01((ind.amount_yi ?? 0) / 2);
    out.push(mkScore("region_liquidity", w.region_liquidity, rPart + lPart,
      `区域命中(${ind.top_region ?? "没有地区行"})→ ${fmt(rPart, 1)};当天成交额 ${fmt(ind.amount_yi)} 亿 / 2 亿 → ${fmt(lPart, 1)}`,
      `${fmt(rPart + lPart, 1)} 分`));
  }
  return out;
}

/** A comparable total requires every enabled dimension. Zero-weight dimensions are disabled. */
export function totalsOf(scores: StrategyScore[]) {
  const enabled = scores.filter((s) => s.weight > 0);
  const live = enabled.filter((s) => s.score !== null);
  const outOf = live.reduce((acc, s) => acc + s.weight, 0);
  const configured = enabled.reduce((acc, s) => acc + s.weight, 0);
  const missing = enabled.filter((s) => s.score === null).map((s) => s.label);
  const earned = live.reduce((acc, s) => acc + (s.score ?? 0), 0);
  return {
    total: configured > 0 && !missing.length ? (100 * earned) / configured : null,
    earned, out_of: outOf, coverage: configured > 0 ? (100 * outOf) / configured : 0, missing,
  };
}

export const totalShown = (t: ReturnType<typeof totalsOf>): string => {
  if (t.total !== null) return `${t.total.toFixed(1)} / 100`;
  if (!t.out_of) return "无可计分数据";
  return `部分得分 ${t.earned.toFixed(1)} / ${t.out_of}（覆盖 ${t.coverage.toFixed(1)}% 权重）`;
};

/** 行情层门槛(批量行情就够的:ST / 成交额 / 市盈率)—— 决定谁进深筛 */
export function tier1GateStates(ind: Pick<StockIndicators, "st" | "amount_yi" | "pe_ttm" | "name">, rules: StrategyRules): CheckState[] {
  const g = rules.gates;
  const states: CheckState[] = [];
  if (g.exclude_st) states.push(ind.st === null ? "missing" : ind.st ? "unmet" : "met");
  states.push(ind.amount_yi === null || ind.amount_yi === 0 ? "missing" : ind.amount_yi >= g.amount_min_yi ? "met" : "unmet");
  if (g.pe_max !== null) states.push(ind.pe_ttm === null ? "missing" : ind.pe_ttm <= 0 || ind.pe_ttm > g.pe_max ? "unmet" : "met");
  return states;
}

// ────────────────────────── 信封解析 ──────────────────────────

interface Ev { field?: string; value?: unknown; period?: string; note?: string; record_key?: string }
interface Env { status?: string; evidence?: unknown; reason?: string; degraded?: string; extra?: Record<string, unknown>; missing?: unknown }

function evidencesOf(env: unknown): Ev[] {
  return env && typeof env === "object" && Array.isArray((env as Env).evidence) ? (env as Env).evidence as Ev[] : [];
}
function numOf(v: unknown): number | null { return typeof v === "number" && Number.isFinite(v) ? v : null; }
const envFailed = (env: unknown) => !env || (env as Env).status === "failed";

/** 新浪财报三表:一个科目的 报告期 → 值(无 record_key,逐期一条证据) */
function sinaSeries(env: unknown, field: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of evidencesOf(env)) {
    if (e.field !== field) continue;
    const v = numOf(e.value);
    const p = String(e.period ?? "");
    if (v !== null && p) out.set(p, v);
  }
  return out;
}
/** 年报期(报告期以 -12-31 收尾)按新到旧 */
const annualPeriods = (series: Map<string, number>) => [...series.keys()].filter((p) => p.endsWith("-12-31")).sort().reverse();

interface DivRow { dps10: number; exdate: string; fy: string | null }

/** 东财分红送转:每 10 股派现(元)→ 行;报告期年度从 note 的「报告期=」取;dividend_record_count=0 = 真没分过红 */
function dividendRowsOf(env: unknown): DivRow[] | null {
  if (envFailed(env)) return null;
  const rows: DivRow[] = [];
  for (const e of evidencesOf(env)) {
    if (e.field !== "dividend_pretax_per_10_shares") continue;
    const v = numOf(e.value);
    const ex = String(e.period ?? "");
    if (v === null || !ex) continue;
    const fy = /报告期=(\d{4})/.exec(String(e.note ?? ""))?.[1] ?? null;
    rows.push({ dps10: v, exdate: ex.slice(0, 10), fy });
  }
  return rows;
}
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** 近 12 个月(按除权除息日)每股现金分红,元;没取到 = null;取到了但没有 → 0(真没分) */
function dpsTtmOf(rows: DivRow[] | null, now: Date): number | null {
  if (rows === null) return null;
  const from = dayOf(new Date(now.getTime() - 365 * 86400_000));
  const to = dayOf(now);
  return rows.filter((r) => r.exdate >= from && r.exdate <= to).reduce((acc, r) => acc + r.dps10, 0) / 10;
}

/** 连续分红年数:从最近一个有现金分红的报告期年度往前数;没取到 = null;从没分红 = 0 */
function divYearsOf(rows: DivRow[] | null): number | null {
  if (rows === null) return null;
  if (rows.some((row) => !row.fy)) return null;
  const years = new Set(rows.map((r) => Number(r.fy)).filter((y) => Number.isFinite(y) && y > 1990));
  if (!years.size) return 0;
  const max = Math.max(...years);
  let n = 0;
  for (let y = max; years.has(y); y--) n++;
  return n;
}

/** 主营构成「按地区」:record_key = `{period}|按地区|{区域名}`,占比是源给的小数(0.86 = 86%) */
function regionRowsOf(env: unknown): { name: string; share: number }[] | null {
  if (envFailed(env)) return null;
  const out: { name: string; share: number }[] = [];
  for (const e of evidencesOf(env)) {
    if (e.field !== "main_business_sales_share" || typeof e.record_key !== "string") continue;
    const parts = e.record_key.split("|");
    if (parts.length < 3 || parts[1] !== "按地区") continue;
    const share = numOf(e.value);
    if (share === null || !parts[2]) continue;
    out.push({ name: parts.slice(2).join("|"), share });
  }
  return out.length ? out.sort((a, b) => b.share - a.share) : [];
}

function controllerNamesOf(env: unknown): string[] {
  if (envFailed(env)) return [];
  return [...new Set(evidencesOf(env).flatMap((ev) => ev.field === "actual_controller_name" && typeof ev.value === "string" && ev.value.trim() ? [ev.value.trim()] : []))];
}

function bond10yOf(env: unknown): { bond_10y: number | null; as_of: string | null } {
  if (envFailed(env)) return { bond_10y: null, as_of: null };
  const ev = evidencesOf(env).find((e) => e.field === "yield_10y" && String(e.record_key ?? "").includes("国债"));
  const v = ev ? numOf(ev.value) : null;
  return { bond_10y: v, as_of: v === null ? null : String(ev?.period ?? "") || null };
}

// ────────────────────────── 深筛(每只 6 个端点) ──────────────────────────

const DEEP_ENDPOINTS = [
  { ep: "em_actual_controllers", label: "实际控制人", args: {} },
  { ep: "em_dividend_history", label: "分红送转", args: { page_size: 60 } },
  { ep: "sina_cashflow", label: "现金流量表", args: { num: 12 } },
  { ep: "sina_income_statement", label: "利润表", args: { num: 12 } },
  { ep: "sina_balance_sheet", label: "资产负债表", args: { num: 4 } },
  { ep: "em_main_business", label: "主营构成", args: { periods: 1 } },
] as const;

export interface DeepBundle { envs: Record<string, unknown>; fails: string[] }

/** 深筛端点失败后的重试间隔:东财 / 新浪在突发批量下会间歇断连,等一拍再试一次大多能恢复 */
const DEEP_RETRY_DELAY_MS = 1_500;

const sleepMs = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason ?? new Error("aborted")); return; }
  const t = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason ?? new Error("aborted")); }, { once: true });
});

async function deepFetchOnce(ctx: ServiceContext, ep: string, args: Record<string, unknown>, sym: string, consistency: { mode: "fresh" } | undefined, signal: AbortSignal): Promise<{ env?: unknown; err?: string }> {
  try {
    const r = await fetchEndpoint(ctx, { endpoint: ep, symbol: sym, args, ...(consistency ? { consistency } : {}), signal });
    return { env: r.envelope };
  } catch (e) {
    if (signal.aborted) throw e;
    return { err: (e instanceof Error ? e.message : String(e)).slice(0, 60) };
  }
}

/** 失败(抛错或信封 failed)的端点重试一次;两次都失败才记进 fails,信封本身保留给下游按缺数据处理 */
async function deepDiveOne(ctx: ServiceContext, sym: string, signal: AbortSignal, consistency: { mode: "fresh" } | undefined, gates: StrategyGates): Promise<DeepBundle> {
  const envs: Record<string, unknown> = {};
  const fails: string[] = [];
  const why = (p: { env?: unknown; err?: string }): string | null =>
    p.err ?? (p.env !== undefined && envFailed(p.env) ? failedNote(p.env) || "没取到" : null);
  for (const d of DEEP_ENDPOINTS) {
    if ((!gates.regions.length && d.ep === "em_main_business") || (!gates.controller_state && d.ep === "em_actual_controllers")) continue;
    let pick = await deepFetchOnce(ctx, d.ep, { ...d.args }, sym, consistency, signal);
    if (why(pick)) {
      await sleepMs(DEEP_RETRY_DELAY_MS, signal);
      const again = await deepFetchOnce(ctx, d.ep, { ...d.args }, sym, consistency, signal);
      if (!why(again)) pick = again;
    }
    const w = why(pick);
    if (pick.env !== undefined) envs[d.ep] = pick.env;
    if (w) fails.push(`${d.label}:${w}`);
  }
  return { envs, fails };
}

/** 深筛信封 → 指标(缺的端点 → 对应指标 null) */
export function deepIndicatorsOf(bundle: DeepBundle, rules: StrategyRules, now: Date, symbol?: string): Partial<StockIndicators> & { regions: { name: string; share: number }[] | null } {
  const g = rules.gates;
  const divRows = dividendRowsOf(bundle.envs.em_dividend_history);
  const dps = dpsTtmOf(divRows, now);
  const years = divYearsOf(divRows);
  const cfoSeries = sinaSeries(bundle.envs.sina_cashflow, "cfo");
  const npSeries = sinaSeries(bundle.envs.sina_income_statement, "net_profit_parent");
  const epsSeries = sinaSeries(bundle.envs.sina_income_statement, "eps_basic");
  const cfoAnnual = annualPeriods(cfoSeries);
  const npAnnual = annualPeriods(npSeries);
  // Use the latest annual statement. Interim dividends still enter TTM by ex-date.
  const fyPeriod = annualPeriods(new Map([...npSeries, ...epsSeries]))[0] ?? null;
  const divFy = fyPeriod?.slice(0, 4) ?? null;
  const eps = fyPeriod ? epsSeries.get(fyPeriod) ?? null : null;
  const ambiguousFy = divRows?.some((r) => !r.fy && divFy !== null && r.exdate >= `${divFy}-01-01`);
  const dpsFy = divRows && divFy && !ambiguousFy
    ? divRows.filter((r) => r.fy === divFy && r.exdate <= dayOf(now)).reduce((acc, r) => acc + r.dps10, 0) / 10
    : null;
  const payout = dpsFy !== null && eps !== null && eps > 0 ? dpsFy / eps : null;
  // 现金流:近 N 个年报期为正的年数;现金流 / 净利润用最近年报期
  const needYears = Math.max(1, g.cfo_years_min);
  const latestCfoPeriod = [npAnnual[0], cfoAnnual[0]].filter((p): p is string => !!p).sort().at(-1);
  const expectedCfoPeriods = latestCfoPeriod
    ? Array.from({ length: needYears }, (_, i) => `${Number(latestCfoPeriod.slice(0, 4)) - i}-12-31`)
    : [];
  const cfoYears = expectedCfoPeriods.length && expectedCfoPeriods.every((p) => cfoSeries.has(p))
    ? expectedCfoPeriods.filter((p) => cfoSeries.get(p)! > 0).length : null;
  const latestCfo = latestCfoPeriod ? cfoSeries.get(latestCfoPeriod) ?? null : null;
  const latestNp = latestCfoPeriod ? npSeries.get(latestCfoPeriod) ?? null : null;
  const cfoNp = latestCfo !== null && latestNp !== null && latestNp > 0 ? latestCfo / latestNp : null;
  // 季度累计口径(最近一个报告期,含中报 / 季报):只作行级参考,不进门槛
  const qPeriod = [...new Set([...cfoSeries.keys(), ...npSeries.keys()])].sort().reverse()[0] ?? null;
  const qCfo = qPeriod ? cfoSeries.get(qPeriod) ?? null : null;
  const qNp = qPeriod ? npSeries.get(qPeriod) ?? null : null;
  const cfoNpQ = qCfo !== null && qNp !== null && qNp > 0 ? qCfo / qNp : null;
  // 负债:最近一期 总负债 ÷ 总资产
  const liab = sinaSeries(bundle.envs.sina_balance_sheet, "total_liabilities");
  const assets = sinaSeries(bundle.envs.sina_balance_sheet, "total_assets");
  let debtRatio: number | null = null;
  for (const p of [...liab.keys()].sort().reverse()) {
    const l = liab.get(p) ?? null;
    const a = assets.get(p) ?? null;
    if (l !== null && a !== null && a > 0) { debtRatio = l / a; break; }
  }
  const regions = regionRowsOf(bundle.envs.em_main_business);
  const top = regions && regions.length ? regions[0]! : null;
  const controllers = controllerNamesOf(bundle.envs.em_actual_controllers);
  const controller = controllerStateOf(controllers, symbol);
  return {
    div_dps_ttm: dps, div_years: years, payout, cfo_years: cfoYears, cfo_np: cfoNp, debt_ratio: debtRatio,
    div_dps_fy: dpsFy, div_fy: divFy, eps_fy: eps, np_latest: latestNp, cfo_latest: latestCfo,
    annual_periods: cfoYears === null ? expectedCfoPeriods.filter((p) => cfoSeries.has(p)).length : cfoAnnual.length,
    cfo_np_q: cfoNpQ, cfo_np_q_period: qPeriod,
    top_region: top?.name ?? null, top_region_share: top?.share ?? null,
    region_hit: top ? g.regions.includes(regionClusterOf(top.name) ?? "") : null,
    controller_nature: controllers.join("、") || null, controller_state: controller.state, controller_reference: controller.reference,
    regions,
  };
}

// ────────────────────────── 主流程 ──────────────────────────

const SOURCES_BASE = ["腾讯批量行情(价格 / 市盈率 / 市净率 / 成交额 / 简称)", "东财分红送转历史", "新浪财报三表(现金流量表 / 利润表 / 资产负债表)", "中债国债收益率曲线(10 年)"];

/** 行情层 + 深筛层 + 基准 → 一只的完整读数 */
function indicatorsOf(m: { symbol: string; name: string }, q: QuoteRow | undefined, deep: (Partial<StockIndicators> & { regions: { name: string; share: number }[] | null }) | undefined, bond: { bond_10y: number | null }, rules: StrategyRules, now: Date): StockIndicators {
  const f = q?.fields ?? {};
  const price = numOf(f.price);
  const dps = deep?.div_dps_ttm ?? null;
  const tax = 1 - rules.scoring.dividend_tax_pct / 100;
  const yieldPre = dps !== null && price !== null && price > 0 ? (dps / price) * 100 : null;
  const yieldAfter = yieldPre !== null ? yieldPre * tax : null;
  const spread = yieldAfter !== null && bond.bond_10y !== null ? yieldAfter - bond.bond_10y : null;
  const amountWan = numOf(f.turnover_amount);
  return {
    name: q?.name ? tidyName(q.name) : m.name,
    price,
    pe_ttm: numOf(f.pe_ttm),
    pb: numOf(f.pb),
    market_cap_yi: numOf(f.market_cap),
    amount_yi: amountWan === null ? null : amountWan / 1e4,
    turnover_pct: numOf(f.turnover_rate),
    st: q ? isStName(q.name) : null,
    halted: q?.halted ?? null,
    div_dps_ttm: dps,
    div_yield_ttm: yieldPre,
    div_yield_after_tax: yieldAfter,
    spread_pp: spread,
    div_years: deep?.div_years ?? null,
    payout: deep?.payout ?? null,
    div_dps_fy: deep?.div_dps_fy ?? null,
    div_fy: deep?.div_fy ?? null,
    eps_fy: deep?.eps_fy ?? null,
    np_latest: deep?.np_latest ?? null,
    cfo_latest: deep?.cfo_latest ?? null,
    annual_periods: deep?.annual_periods ?? 0,
    cfo_np_q: deep?.cfo_np_q ?? null,
    cfo_np_q_period: deep?.cfo_np_q_period ?? null,
    bond_10y: bond.bond_10y,
    cfo_years: deep?.cfo_years ?? null,
    cfo_np: deep?.cfo_np ?? null,
    debt_ratio: deep?.debt_ratio ?? null,
    top_region: deep?.top_region ?? null,
    top_region_share: deep?.top_region_share ?? null,
    region_hit: deep?.region_hit ?? null,
    controller_nature: deep?.controller_nature ?? null,
    controller_state: deep?.controller_state ?? null,
    controller_reference: deep?.controller_reference,
  };
}

/**
 * 策略筛选主流程:范围 → 批量行情 → 10 年国债 → 行情层门槛 → 深筛(上限 deep_cap)→ 逐只门槛 + 打分 → 排序。
 * 排序:先「全部满足」组(按总分降序,同分按代码),再「缺数据」组(按代码),最后「有不满足」组(按总分降序)。
 */
export async function strategyScreen(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<StrategyScreenResult> {
  const uid = query.universe ?? "watch";
  if (!UNIVERSES.some((u) => u.id === uid)) throw new ServiceError("bad_query", `没有这个范围:${uid.slice(0, 20)}`);
  const rules = parseStrategyRules(query.rules);
  const consistency = query.refresh === "1" ? { mode: "fresh" as const } : undefined;
  const gaps: string[] = [];

  const { info, members } = await resolveUniverse(ctx, uid, signal, consistency, gaps);
  const qf = await fetchQuoteRows(ctx, members, consistency, signal, gaps);
  const quotes = qf.rows;

  const bond = await (async () => {
    try {
      const r = await fetchEndpoint(ctx, { endpoint: "chinabond_yield_curve", args: { curve: "treasury" }, ...(consistency ? { consistency } : {}), signal });
      const got = bond10yOf(r.envelope);
      if (got.bond_10y === null) gaps.push(`10 年国债收益率没取到(${failedNote(r.envelope) || "曲线里没有国债的 10 年点"})`);
      return { ...got, source: "中债国债收益率曲线(10 年,最近一个交易日)" };
    } catch (e) {
      if (signal.aborted) throw e;
      gaps.push(`10 年国债收益率没取到(${(e instanceof Error ? e.message : String(e)).slice(0, 60)})`);
      return { bond_10y: null as number | null, as_of: null as string | null, source: "中债国债收益率曲线(10 年)" };
    }
  })();

  // ── 行情层门槛 → 谁进深筛(行情层有不满足的不进,缺数据的也进 —— 深度指标多为日期口径,不依赖当天成交) ──
  const tier1 = members.map((m) => ({ m, q: quotes.get(m.symbol) }));
  const survivors: string[] = [];
  for (const { m, q } of tier1) {
    const ind = indicatorsOf(m, q, undefined, bond, rules, now);
    if (!tier1GateStates(ind, rules).includes("unmet")) survivors.push(m.symbol);
  }
  const deepList = survivors.slice(0, rules.deep_cap);
  const skipped = survivors.slice(rules.deep_cap);
  const skippedSet = new Set(skipped);
  if (skipped.length) gaps.push(`深筛上限 ${rules.deep_cap} 只:行情层过了门槛的共 ${survivors.length} 只,其余 ${skipped.length} 只没做深度指标,记缺数据`);

  const bundles = new Map<string, DeepBundle>();
  const failTally = new Map<string, { n: number; sample: string }>();
  await pool(deepList, DEEP_CONCURRENCY, async (sym) => {
    const b = await deepDiveOne(ctx, sym, signal, consistency, rules.gates);
    bundles.set(sym, b);
    for (const f of b.fails) {
      const label = f.slice(0, f.indexOf(":"));
      const t = failTally.get(label) ?? { n: 0, sample: "" };
      t.n++;
      t.sample ||= `${sym} ${f.slice(f.indexOf(":") + 1)}`;
      failTally.set(label, t);
    }
  });
  if (signal.aborted) throw signal.reason ?? new Error("aborted");
  for (const [label, t] of failTally) gaps.push(`深筛:${label}没取到 ${t.n} 只(例:${t.sample})`);

  // ── 逐只:门槛 + 打分 + 排序 ──
  const rows: StrategyRow[] = tier1.map(({ m, q }) => {
    const deep = bundles.get(m.symbol);
    const ind = indicatorsOf(m, q, deep ? deepIndicatorsOf(deep, rules, now, m.symbol) : undefined, bond, rules, now);
    const gates = gatesOf(ind, rules);
    const scores = scoresOf(ind, rules);
    const t = totalsOf(scores);
    const deep_status: StrategyRow["deep_status"] = deep ? "evaluated" : skippedSet.has(m.symbol) ? "skipped_limit" : "not_eligible";
    return { symbol: m.symbol, name: ind.name || m.name, verdict: verdictOfGates(gates), deep: Boolean(deep), deep_status, score_coverage_pct: t.coverage, gates, scores, total: t.total, total_shown: totalShown(t), missing_dims: t.missing, refs: refsOf(ind, rules, now), ind };
  });
  const rank = (a: StrategyRow, b: StrategyRow) =>
    (b.total ?? -1) - (a.total ?? -1) || a.symbol.localeCompare(b.symbol);
  rows.sort((a, b) =>
    (a.verdict === b.verdict ? 0 : a.verdict === "met" ? -1 : b.verdict === "met" ? 1 : a.verdict === "missing" ? -1 : 1) ||
    (a.verdict === "missing" ? a.symbol.localeCompare(b.symbol) : rank(a, b)));

  const counts: Record<CheckState, number> = { met: 0, unmet: 0, missing: 0 };
  for (const r of rows) counts[r.verdict] += 1;
  const top = rows.filter((r) => r.verdict === "met" && r.deep && r.total !== null).slice(0, rules.top_n).map((r) => r.symbol);

  return {
    universe: info,
    rules,
    benchmark: { bond_10y: bond.bond_10y, as_of: bond.as_of, source: bond.source },
    deep: { cap: rules.deep_cap, attempted: deepList.length, done: bundles.size, truncated: skipped.length > 0 },
    rows, counts, top,
    calibers: CALIBERS, checklist: REVIEW_CHECKLIST, risks: RISKS, etf_note: ETF_NOTE, framing: FRAMING,
    generated_at: now.toISOString(),
    gaps,
    sources: [...SOURCES_BASE, ...(rules.gates.regions.length ? ["东财主营构成(按地区)"] : []), ...(rules.gates.controller_state ? ["东财 F10 实际控制人名单"] : []), info.source],
  };
}

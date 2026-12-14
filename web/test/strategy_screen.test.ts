// 策略筛选的界面层:查询串与表单核对(与后端 parseStrategyRules 同范围);结果区用夹具渲染,
// 断言用户看得到什么 —— 措辞(不是买卖建议)、门槛三态、每个维度的算式、缺分归一、口径、复核清单、风险、ETF 说明、缺口。
// 持仓范围的名单与逐只结果按产品规则不发 AI(PERSONAL_TRADES_TO_AI)。
// 策略文档导入:提取回来的规则换回表单(单位换算方向与查询串相反)、文档原文随 POST 交给当前接入的 AI。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { ApiError, backend } from "../src/verticals/finance/lib/backend.ts";
import { HOME_FEATURE_GROUPS } from "../src/verticals/finance/lib/homeFeatures.ts";
import { NAV_SECTIONS } from "../src/verticals/finance/lib/nav.ts";
import {
  DIMS, defaultForm, formError, parseStoredForm, rulesToForm, savedStrategyFrom, strategyQuery,
  type CheckState, type SavedStrategy, type StrategyForm, type StrategyGate, type StrategyRow, type StrategyRules, type StrategyScreenResult,
} from "../src/verticals/finance/lib/strategy.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const PAGE = "/src/verticals/finance/pages/StrategyScreen.tsx";

// ────────────────────────── 表单与查询串 ──────────────────────────

test("查询串:默认规则与后端 DEFAULT_RULES 同值;百分数换成小数;关掉的门发 null", () => {
  const q = new URLSearchParams(strategyQuery(defaultForm()));
  assert.equal(q.get("universe"), "watch");
  const rules = JSON.parse(q.get("rules")!) as Record<string, Record<string, unknown> & { weights: Record<string, number> }>;
  assert.deepEqual(rules.gates, {
    pe_max: 15, div_yield_min: 4, spread_min_pp: 1.5, div_years_min: 3, payout_min: 0.3,
    cfo_years_min: 3, cfo_np_min: 0.8, debt_max: null, amount_min_yi: 0.5,
    regions: ["京津冀", "长三角", "珠三角"], exclude_st: true, controller_state: true,
  });
  assert.deepEqual(rules.scoring.weights, { spread: 25, valuation: 20, dividend: 20, cashflow: 15, reform: 10, region_liquidity: 10 });
  assert.equal(rules.scoring.dividend_tax_pct, 10);
  assert.equal(rules.top_n, 15);
  assert.equal(rules.deep_cap, 60);

  const f = defaultForm();
  const off = strategyQuery({ ...f, pe_gate: false, debt_gate: true, debt_max_pct: "60", payout_min_pct: "35" });
  const rules2 = JSON.parse(new URLSearchParams(off).get("rules")!) as { gates: Record<string, unknown> };
  assert.equal(rules2.gates.pe_max, null, "市盈率门关掉发 null");
  assert.equal(rules2.gates.debt_max, 0.6, "60% → 0.6");
  assert.equal(rules2.gates.payout_min, 0.35);
  assert.equal(strategyQuery(f, true).endsWith("&refresh=1"), true);
});

test("提取回来的规则 → 表单:与查询串互为反方向;往返一致;门关着的取消勾选", () => {
  const rules = JSON.parse(new URLSearchParams(strategyQuery(defaultForm())).get("rules")!) as StrategyRules;
  const f = rulesToForm(rules);
  assert.equal(f.universe, "watch");
  assert.equal(f.pe_gate, true);
  assert.equal(f.pe_max, "15");
  assert.equal(f.debt_gate, false, "后端发 null 的门在表单上是关着的");
  assert.equal(f.div_yield_min, "4");
  assert.equal(f.spread_min_pp, "1.5");
  assert.equal(f.payout_min_pct, "30", "0.3 → 30%");
  assert.deepEqual(f.regions, ["京津冀", "长三角", "珠三角"]);
  assert.equal(f.exclude_st, true);
  assert.equal(f.controller_state, true);
  assert.equal(f.weights.spread, "25");
  assert.equal(f.dividend_tax_pct, "10");
  assert.equal(f.top_n, "15");
  assert.equal(f.deep_cap, "60");
  // 往返:填回去再发出去,与原来同一份查询串,提交前也核得过
  assert.equal(strategyQuery(f), strategyQuery(defaultForm()));
  assert.equal(formError(f), "");

  // 关着的门保留一个还在用的数字;小数按百分数换算
  const off = rulesToForm(
    { ...rules, gates: { ...rules.gates, pe_max: null, debt_max: 0.8333, payout_min: 0.8333, regions: ["长三角"] } },
    { ...defaultForm(), universe: "hs300", pe_max: "12" },
  );
  assert.equal(off.pe_gate, false);
  assert.equal(off.pe_max, "12", "门关着也留着原来在用的数字,重新勾上不是空框");
  assert.equal(off.debt_gate, true);
  assert.equal(off.debt_max_pct, "83.33");
  assert.equal(off.payout_min_pct, "83.33");
  assert.deepEqual(off.regions, ["长三角"]);
  assert.equal(off.universe, "hs300", "范围是页面自己的选择,规则里不带");
});

test("提交前核对:范围与后端钳制一致;权重全 0、区域全不勾都拦下", () => {
  assert.equal(formError(defaultForm()), "");
  const patch = (p: Partial<StrategyForm>) => ({ ...defaultForm(), ...p });
  assert.match(formError(patch({ pe_max: "abc" })), /市盈率上限不是合法数字/);
  assert.match(formError(patch({ pe_max: "300" })), /市盈率上限要在 0.5–200 之间/);
  assert.match(formError(patch({ div_years_min: "2.5" })), /连续分红年数要是不超过 50 的整数/);
  assert.match(formError(patch({ debt_gate: true, debt_max_pct: "-1" })), /资产负债率上限要在 0–100 之间/);
  assert.equal(formError(patch({ debt_gate: false, debt_max_pct: "" })), "", "负债门关着,空值不拦");
  assert.match(formError(patch({ weights: { spread: "0", valuation: "0", dividend: "0", cashflow: "0", reform: "0", region_liquidity: "0" } })), /不能全是 0/);
  assert.match(formError(patch({ weights: { ...defaultForm().weights, spread: "101" } })), /股息率与国债利差/);
  assert.match(formError(patch({ regions: [] })), /区域至少勾一个/);
  assert.equal(formError(patch({ pe_gate: false, pe_max: "" })), "", "市盈率门关着,空值不拦");
});

test("本机记住的规则:坏数据退回默认;范围、区域、权重逐项认", () => {
  assert.deepEqual(parseStoredForm(null), defaultForm());
  assert.deepEqual(parseStoredForm("{bad"), defaultForm());
  const saved = { ...defaultForm(), universe: "hs300" as const, regions: ["长三角"], weights: { ...defaultForm().weights, spread: "30" }, pe_gate: false };
  assert.deepEqual(parseStoredForm(JSON.stringify(saved)), saved);
  const junk = parseStoredForm(JSON.stringify({ universe: "nope", regions: ["东北", "长三角", 3], weights: { spread: 40, valuation: "x" }, pe_gate: "yes", top_n: 99999 }));
  assert.deepEqual(junk.regions, ["长三角"], "不认识的区域丢掉");
  assert.equal(junk.weights.spread, "40");
  assert.equal(junk.weights.valuation, "20", "坏的值用默认");
  assert.equal(junk.pe_gate, true, "非布尔用默认");
  assert.equal(junk.universe, "watch");
});

test("导航与首页目录:策略筛选在候选池之后", () => {
  const tools = NAV_SECTIONS.find((s) => s.label === "研究工具")!;
  const tos = tools.pages.map((p) => p.to);
  // 12-11:量化研究跟在策略筛选之后;12-12:四度空间(TPO)排最后;候选池 → 策略筛选的相邻关系不变
  assert.deepEqual(tos.slice(-4, -2), ["/candidates", "/strategy-screen"]);
  assert.equal(tos.at(-2), "/quant");
  assert.equal(tos.at(-1), "/tpo");
  assert.deepEqual(tools.pages.find((p) => p.to === "/strategy-screen"), { to: "/strategy-screen", label: "策略筛选", icon: "ListChecks" });
  const home = HOME_FEATURE_GROUPS.find((g) => g.title === "研究工具")!;
  assert.ok(home.features.some((f) => f.to === "/strategy-screen"));
});

test("前端调用:GET /view/strategy_screen,查询串原样带上", async () => {
  const prev = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input) => {
    urls.push(String(input));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.strategyScreen(strategyQuery(defaultForm()));
  } finally { globalThis.fetch = prev; }
  assert.equal(urls.length, 1);
  assert.ok(urls[0]!.startsWith("/api/view/strategy_screen?universe=watch&rules="), urls[0]!);
});

test("前端调用:策略文档 POST /view/strategy_screen,文档原文与当前接入的 AI 一起交给后端", async () => {
  const prevFetch = globalThis.fetch;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => JSON.stringify({ schemaVersion: 2, source: { provider: "openai-api", baseURL: "", apiKey: "sk-test-api-key-0123456789", model: "test-model" } }) },
  });
  const seen: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
  globalThis.fetch = (async (input, init) => {
    seen.push({ url: String(input), method: String(init?.method ?? "GET"), body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    return new Response(JSON.stringify({
      rules: { gates: { pe_max: 12, div_yield_min: 5, spread_min_pp: 2, div_years_min: 4, payout_min: 0.4, cfo_years_min: 3, cfo_np_min: 0.9, debt_max: null, amount_min_yi: 1, regions: ["京津冀", "长三角"], exclude_st: true, controller_state: true }, scoring: { weights: { spread: 30, valuation: 25, dividend: 20, cashflow: 15, reform: 5, region_liquidity: 5 }, dividend_tax_pct: 10 }, top_n: 10, deep_cap: 40 },
      warnings: ["市盈率(TTM)上限 300 超出 0.5–200,按上限钳到 200"],
      extracted_at: "2026-12-10T06:00:00.000Z",
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const r = await backend.strategyScreenImport("# 我的选股框架\n市盈率不超过 12 倍");
    assert.equal(r.rules.gates.pe_max, 12);
    assert.equal(r.warnings.length, 1);
    assert.equal(seen.length, 1, "自填 / 模板端点不必先探本机订阅的登录态");
    assert.ok(seen[0]!.url.startsWith("/api/view/strategy_screen"), seen[0]!.url);
    assert.equal(seen[0]!.method, "POST");
    assert.equal(seen[0]!.body?.md, "# 我的选股框架\n市盈率不超过 12 倍");
    assert.equal(seen[0]!.body?.executionMode, "agent");
    assert.equal((seen[0]!.body?.llm as { provider?: string })?.provider, "openai-api");
  } finally {
    globalThis.fetch = prevFetch;
    if (prevStorage) Object.defineProperty(globalThis, "localStorage", prevStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("没接入 AI:提取前先拦住,给出可行动的中文原因", async () => {
  const prevFetch = globalThis.fetch;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response("{}", { status: 200 }); }) as typeof fetch;
  try {
    await assert.rejects(backend.strategyScreenImport("# 框架"), (e) => e instanceof ApiError && e.code === "ai_not_configured" && /接入 AI/.test(e.message));
    assert.equal(calls, 0, "没接入就不该发请求");
  } finally {
    globalThis.fetch = prevFetch;
    if (prevStorage) Object.defineProperty(globalThis, "localStorage", prevStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

// ────────────────────────── 结果区渲染(夹具) ──────────────────────────

const G = (id: string, label: string, state: CheckState, shown: string, source = "腾讯批量行情"): StrategyGate =>
  ({ id, label, state, shown, value: null, source });

const QUOTE_GATES_MET = [
  G("st", "负面排除:ST / *ST / 退市整理", "met", "不是 ST", "腾讯批量行情里的证券简称"),
  G("amount", "流动性:当天成交额 ≥ 0.5 亿元", "met", "当天 6 亿元"),
  G("pe", "估值:市盈率(TTM) ≤ 15 倍", "met", "10 倍"),
];
const DIV_GATES_MET = [
  G("div_yield", "分红:税前股息率(TTM) ≥ 4%", "met", "5%", "东财分红送转历史 + 腾讯行情"),
  G("spread", "分红:税后利差(− 10 年国债) ≥ 1.5 个百分点", "met", "税后 4.5% − 10 年国债 → 利差 2.8 个百分点", "东财分红送转 + 中债国债收益率曲线"),
  G("div_years", "分红可持续:连续分红 ≥ 3 年", "met", "连续 3 年", "东财分红送转历史"),
  G("payout", "分红可持续:分红率 ≥ 30%", "met", "83.33%", "东财分红送转 + 新浪利润表"),
  G("cfo_years", "现金流:近 3 个年报期经营现金流为正", "met", "3 / 3 年为正", "新浪财报三表(现金流 / 利润)"),
  G("cfo_np", "现金流:经营现金流 / 净利润 ≥ 0.8", "met", "1(最近年度)", "新浪财报三表(现金流 / 利润)"),
  G("region", "地区:主要收入区域在 京津冀 / 长三角 / 珠三角", "met", "收入占比最高:华东(60%)", "东财主营构成(按地区)"),
  G("controller", "实控人性质(代理):第一大自然股东是国有", "met", "第一大自然股东性质:国有法人", "东财十大流通股东(股东性质)"),
];

const IND_FULL = {
  name: "样本甲", price: 100, pe_ttm: 10, pb: 0.9, market_cap_yi: 500, amount_yi: 6, turnover_pct: 1,
  st: false, halted: false, div_dps_ttm: 5, div_yield_ttm: 5, div_yield_after_tax: 4.5, spread_pp: 2.8,
  div_years: 3, payout: 0.8333, cfo_years: 3, cfo_np: 1, debt_ratio: 0.6,
  top_region: "华东", top_region_share: 0.6, region_hit: true, controller_nature: "国有法人", controller_state: true,
};

const ROW_MET: StrategyRow = {
  symbol: "600001", name: "样本甲", verdict: "met", deep: true,
  gates: [...QUOTE_GATES_MET, ...DIV_GATES_MET],
  scores: [
    { id: "spread", label: "股息率与国债利差", weight: 25, score: 25, formula: "25 × min(2.8 / 2.0, 1)", shown: "25 分" },
    { id: "valuation", label: "估值", weight: 20, score: 20, formula: "PB 0.9 ≤ 1 → 10;PE 10 ≤ 15 → 10(超出按距离折)", shown: "20 分" },
    { id: "dividend", label: "分红可持续性", weight: 20, score: 20, formula: "连续 3 年 / 门槛 3 年 → 10;分红率 83.33% / 门槛 30% → 10", shown: "20 分" },
    { id: "cashflow", label: "现金流质量", weight: 15, score: 15, formula: "经营现金流为正 3 / 3 年 → 7.5;现金流 / 净利润 1 / 门槛 0.8 → 7.5", shown: "15 分" },
    { id: "reform", label: "改革与市值管理催化", weight: 10, score: null, formula: "10 分(国企改革成分 / 回购增持 / 整合预期)", shown: "缺:没有数据源,这一轮不计分" },
    { id: "region_liquidity", label: "地区与流动性", weight: 10, score: 10, formula: "区域命中(华东)→ 5;当天成交额 6 亿 / 2 亿 → 5", shown: "10 分" },
  ],
  total: 100, total_shown: "100.0 / 100(缺 改革与市值管理催化:按其余 90 分权重归一)",
  missing_dims: ["改革与市值管理催化"], ind: IND_FULL,
};

const ROW_MISSING: StrategyRow = {
  symbol: "600002", name: "样本乙", verdict: "missing", deep: false,
  gates: [...QUOTE_GATES_MET,
    G("div_yield", "分红:税前股息率(TTM) ≥ 4%", "missing", "分红历史没取到", "东财分红送转历史 + 腾讯行情"),
    G("spread", "分红:税后利差(− 10 年国债) ≥ 1.5 个百分点", "missing", "股息率没算出来", "东财分红送转 + 中债国债收益率曲线"),
    G("div_years", "分红可持续:连续分红 ≥ 3 年", "missing", "分红历史没取到", "东财分红送转历史"),
    G("payout", "分红可持续:分红率 ≥ 30%", "missing", "分红历史没取到", "东财分红送转 + 新浪利润表"),
    G("cfo_years", "现金流:近 3 个年报期经营现金流为正", "missing", "现金流量表没取到(可重取)", "新浪财报三表(现金流 / 利润)"),
    G("cfo_np", "现金流:经营现金流 / 净利润 ≥ 0.8", "missing", "最近年度净利润或经营现金流没取到", "新浪财报三表(现金流 / 利润)"),
    G("region", "地区:主要收入区域在 京津冀 / 长三角 / 珠三角", "missing", "主营构成(按地区)没取到", "东财主营构成"),
    G("controller", "实控人性质(代理):第一大自然股东是国有", "missing", "十大流通股东没取到", "东财十大流通股东(股东性质)")],
  scores: [
    { id: "spread", label: "股息率与国债利差", weight: 25, score: null, formula: "25 × min(利差 / 2.0, 1)", shown: "缺:股息率没算出来" },
    { id: "valuation", label: "估值", weight: 20, score: 20, formula: "PB 0.9 ≤ 1 → 10;PE 12 ≤ 15 → 10(超出按距离折)", shown: "20 分" },
    { id: "dividend", label: "分红可持续性", weight: 20, score: null, formula: "年数、分红率各 10 分", shown: "缺:连续年数或分红率算不出来" },
    { id: "cashflow", label: "现金流质量", weight: 15, score: null, formula: "年数、现金流 / 净利润各 7.5 分", shown: "缺:年报期不足或净利润没取到" },
    { id: "reform", label: "改革与市值管理催化", weight: 10, score: null, formula: "10 分(国企改革成分 / 回购增持 / 整合预期)", shown: "缺:没有数据源,这一轮不计分" },
    { id: "region_liquidity", label: "地区与流动性", weight: 10, score: null, formula: "区域命中 5 分 + 成交额半分", shown: "缺:主营构成(按地区)或行情没取到" },
  ],
  total: 100, total_shown: "100.0 / 100(缺 股息率与国债利差、分红可持续性、现金流质量、改革与市值管理催化、地区与流动性:按其余 20 分权重归一)",
  missing_dims: ["股息率与国债利差", "分红可持续性", "现金流质量", "改革与市值管理催化", "地区与流动性"],
  refs: ["参考口径:年报期只取到 1 个;最近报告期 2026-09-30(累计口径)经营现金流 ÷ 归母净利润 = 1.25(复核参考,不替代年报门槛)"],
  ind: { ...IND_FULL, name: "样本乙", pe_ttm: 12, div_dps_ttm: null, div_yield_ttm: null, div_yield_after_tax: null, spread_pp: null, div_years: null, payout: null, cfo_years: null, cfo_np: null, debt_ratio: null, top_region: null, top_region_share: null, region_hit: null, controller_nature: null, controller_state: null },
};

const ROW_UNMET: StrategyRow = {
  ...ROW_MISSING, symbol: "600003", name: "样本丙", verdict: "unmet",
  gates: ROW_MISSING.gates.map((g) => g.id === "div_years" ? { ...g, state: "unmet" as CheckState, shown: "连续 1 年", need: "还要连续分红 2 年" } : g),
};

/** 夹具:met 行里带一条不满足门槛(带反推)与参考口径 —— 只为看页面把 need / refs 渲染出来(视图按判定分 tab,默认只渲染 met) */
const ROW_NEED: StrategyRow = {
  ...ROW_MET, symbol: "600004", name: "样本丁",
  gates: ROW_MET.gates.map((g) => g.id === "div_years" ? { ...g, state: "unmet" as CheckState, shown: "连续 2 年", need: "还要连续分红 1 年" } : g),
  refs: ["参考口径:年报期只取到 1 个;最近报告期 2026-09-30(累计口径)经营现金流 ÷ 归母净利润 = 1.25(复核参考,不替代年报门槛)"],
};

const RESULT: StrategyScreenResult = {
  universe: { id: "watch", label: "我的自选", size: 3, as_of: null, source: "我的台账" },
  rules: { gates: { pe_max: 15, div_yield_min: 4, spread_min_pp: 1.5, div_years_min: 3, payout_min: 0.3, cfo_years_min: 3, cfo_np_min: 0.8, debt_max: null, amount_min_yi: 0.5, regions: ["京津冀", "长三角", "珠三角"], exclude_st: true, controller_state: true }, scoring: { weights: { spread: 25, valuation: 20, dividend: 20, cashflow: 15, reform: 10, region_liquidity: 10 }, dividend_tax_pct: 10 }, top_n: 15, deep_cap: 60 },
  benchmark: { bond_10y: 1.7, as_of: "2026-12-09", source: "中债国债收益率曲线" },
  deep: { cap: 60, attempted: 2, done: 2, truncated: false },
  rows: [ROW_MET, ROW_MISSING, ROW_UNMET],
  counts: { met: 1, missing: 1, unmet: 1 },
  top: ["600001"],
  calibers: [
    "地区是代理口径:主营构成「按地区」的收入占比最高区域映射三大区域(注册地没有 A 股端点);只给大区名时按 华北≈京津冀、华东≈长三角、华南≈珠三角 的宽口径映射。",
    "股息率(TTM,税前)= 近 12 个月除权除息的每股现金分红 ÷ 现价;税后 = 税前 ×(1 − 假定税率);利差 = 税后股息率 − 10 年期国债收益率。",
    "改革 / 市值管理催化没有数据源:该维度每轮都缺分,总分按其余维度权重归一到 100,逐行标注。",
  ],
  checklist: [
    "分红逻辑坏没坏:分红率、分红承诺、自由现金流覆盖是否变化?",
    "现金流有没有恶化:经营现金流是否持续低于净利润、应收账款是否异常扩张?",
    "估值修复逻辑还在不在:PB / PE 历史分位、国企改革或市值管理催化是否兑现或推迟?",
    "地区约束是否仍满足:注册地 / 核心资产是否变化,是否被并购重组改变区域属性?",
    "风险警示有没有新增:ST / *ST、非标审计、资金占用、违规担保、面值退市风险?",
  ],
  risks: [
    "地区集中风险:三大区域内部也可能集中在地产链、城投、外贸、钢铁等同一宏观变量上,需行业分散。",
    "高股息可能是「跌出来的」:股息率高不等于分红可持续,必须用现金流和分红率复核。",
    "利率比价会变:10 年期国债收益率回升时,高股息相对债券的性价比收敛,比价不是永久锚。",
    "国企改革是催化不是保证:整合预期可能推迟或落空,不能为重组传闻支付过高溢价。",
    "地区限定会漏掉好公司:主动放弃一部分机会,换取熟悉区域和风险可控,需接受。",
  ],
  etf_note: "ETF 只作辅助工具,用于分散化持有央企高股息资产,不宣称满足地区约束:A 股央企红利类(如 561580)无税无汇率;港股通类(513920 / 513910)要接受 20% 红利税、汇率与流动性风险。不要因为名字里有「央企红利」就认为符合地区策略。",
  framing: "结果是按你设定的策略框架做的门槛判定、得分与关键指标,供逐项复核;不是买卖建议,不含目标价与择时。单只权重与行业分散由你自己把关(策略框架建议单只 ≤ 10–15%、行业覆盖 ≥ 3–4 个)。",
  generated_at: "2026-12-10T06:00:00.000Z",
  gaps: ["深筛:分红送转没取到 1 只(例:600002 分红送转为空)"],
  sources: ["腾讯批量行情(价格 / 市盈率 / 市净率 / 成交额 / 简称)", "东财分红送转历史", "新浪财报三表(现金流量表 / 利润表 / 资产负债表)", "东财主营构成(按地区)", "东财十大流通股东(股东性质代理)", "中债国债收益率曲线(10 年)"],
};

test("结果区:措辞、汇总、分组表、逐条算式、口径、复核清单、风险、ETF、缺口都看得见", async () => {
  await withRenderer(async (r) => {
    const { StrategyResultsView, strategyScreenAiContext } = await r.load(PAGE);
    const { MemoryRouter } = await r.load("react-router-dom");
    const t = textOf(r.html(() => createElement(MemoryRouter, null, createElement(StrategyResultsView, { data: RESULT })), {}));

    // 措辞:结果供复核,不是买卖建议
    assert.match(t, /不是买卖建议,不含目标价与择时/);
    assert.match(t, /单只 ≤ 10–15%、行业覆盖 ≥ 3–4 个/);
    // 汇总:范围、基准、深筛、分组计数
    assert.match(t, /我的自选 共 3 只\(我的台账\)/);
    assert.match(t, /基准:10 年国债 1\.70%\(2026-12-09\)/);
    assert.match(t, /深筛 2\/2 只\(上限 60\)/);
    assert.match(t, /全部满足 1 有缺数据 1 有不满足 1/);
    // 全过那只:判定、总分(缺改革催化归一)、关键读数
    assert.match(t, /600001 样本甲 满足 100\.0 \/ 100\(缺 改革与市值管理催化:按其余 90 分权重归一\) 100 5% 2\.80 10 0\.90 6/);
    // 展开的门槛与打分:每条门槛带来源,每个维度带算式,恒缺的维度写明
    assert.match(t, /门槛与打分/);
    assert.match(t, /满足 负面排除:ST \/ \*ST \/ 退市整理 不是 ST 来源:腾讯批量行情里的证券简称/);
    assert.match(t, /25 × min\(2\.8 \/ 2\.0, 1\)/);
    assert.match(t, /PB 0\.9 ≤ 1 → 10;PE 10 ≤ 15 → 10\(超出按距离折\)/);
    assert.match(t, /缺:没有数据源,这一轮不计分/);
    assert.match(t, /区域命中\(华东\)→ 5;当天成交额 6 亿 \/ 2 亿 → 5/);
    assert.match(t, /每股分红\(TTM\)5 元/);
    assert.match(t, /资产负债率60%/);
    assert.match(t, /第一大自然股东国有法人/);
    // 口径、复核清单、风险、ETF、缺口、来源
    assert.match(t, /口径\(每个数怎么来的\)/);
    assert.match(t, /地区是代理口径/);
    assert.match(t, /季度复核清单/);
    assert.match(t, /分红逻辑坏没坏/);
    assert.match(t, /面值退市风险/);
    assert.match(t, /地区集中风险/);
    assert.match(t, /561580/);
    assert.match(t, /没取到的\(1\)/);
    assert.match(t, /没取到的不算「不满足」/);
    assert.match(t, /深筛:分红送转没取到 1 只/);
    assert.match(t, /中债国债收益率曲线\(10 年\)/);
    assert.match(t, /去研究/);

    // AI 上下文:全过的前几名 + 逐只明细 + 缺口
    const s = strategyScreenAiContext(RESULT);
    assert.match(s, /不是买卖建议/);
    assert.match(s, /基准 10 年国债 1\.70%\(2026-12-09\)/);
    assert.match(s, /深筛 2\/2 只\(上限 60\)/);
    assert.match(s, /全部门槛满足、按总分排前的 1 只:600001/);
    assert.match(s, /600001 样本甲:总分 100\.0 \/ 100\(缺 改革与市值管理催化:按其余 90 分权重归一\);门槛全过/);
    // 缺数据那组:缺的写原因、归一口径,不显示成 0
    assert.match(s, /有缺数据:\n600002 样本乙:总分 100\.0 \/ 100\(缺 股息率与国债利差、.*地区与流动性:按其余 20 分权重归一\)/);
    assert.match(s, /分红历史没取到\(缺数据\)/);
    assert.match(s, /没取到:深筛:分红送转没取到 1 只/);
    // 反推与参考口径:不满足的门槛带「还差」,行带标注的参考口径块(用 met 行夹具渲染,视图按判定分 tab)
    const t2 = textOf(r.html(() => createElement(MemoryRouter, null, createElement(StrategyResultsView, { data: { ...RESULT, rows: [ROW_NEED] } })), {}));
    assert.match(t2, /还要连续分红 1 年/);
    assert.match(t2, /参考口径\(标注出来/);
    assert.match(t2, /不替代年报门槛/);
    const s2 = strategyScreenAiContext({ ...RESULT, rows: [ROW_NEED] });
    assert.match(s2, /还差:还要连续分红 1 年/);
    assert.match(s2, /参考口径:年报期只取到 1 个/);
  });
});

test("AI 上下文与持仓隐私:范围是「我的持仓」时名单、逐只结果和缺口都不发", async () => {
  await withRenderer(async (r) => {
    const { strategyScreenAiContext } = await r.load(PAGE);
    assert.equal(strategyScreenAiContext(null), "策略筛选:还没有结果。");
    const pos: StrategyScreenResult = { ...RESULT, universe: { id: "position", label: "我的持仓", size: 2, as_of: null, source: "我的台账" } };
    const s = strategyScreenAiContext(pos);
    assert.match(s, /我的持仓 共 2 只/);
    assert.match(s, /不发给 AI,请用户在页面上查看/);
    assert.doesNotMatch(s, /600001/, "持仓范围连代码都不发");
    assert.doesNotMatch(s, /前 1 只/, "前几名名单也不发");
    assert.doesNotMatch(s, /分红送转没取到/, "缺口里的代码也不发");
  });
});

test("页面:表单字段、权重、区域、措辞都在;规则只存本机偏好", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PAGE);
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const t = textOf(r.html(() => createElement(MemoryRouter, null, createElement(AiPageProvider, null, createElement(mod.StrategyScreen, null))), {}));
    assert.match(t, /策略筛选/);
    assert.match(t, /不是买卖建议,不含目标价与择时/);
    assert.match(t, /范围/);
    assert.match(t, /市盈率\(TTM\)上限/);
    assert.match(t, /资产负债率上限/);
    assert.match(t, /税前股息率\(TTM\)下限/);
    assert.match(t, /税后利差\(− 10 年国债\)下限/);
    assert.match(t, /分红率下限/);
    assert.match(t, /当天成交额下限/);
    assert.match(t, /假定税率\(算税后股息率\)/);
    assert.match(t, /深筛上限/);
    assert.match(t, /主要收入区域\(至少勾一个\)/);
    for (const rg of ["京津冀", "长三角", "珠三角"]) assert.ok(t.includes(rg));
    assert.match(t, /排除 ST \/ \*ST \/ 退市整理/);
    assert.match(t, /实控人性质须为国有\(代理口径\)/);
    assert.match(t, /打分权重/);
    for (const d of DIMS) assert.ok(t.includes(d.label), d.label);
    assert.match(t, /改革与市值管理催化\(没有数据源,恒缺分\)|改革与市值管理催化/);
    assert.match(t, /开始筛选/);
    assert.match(t, /没取到的写原因、记「缺数据」,不显示成 0/);
  });
});

test("页面:「从策略文档导入」这一块看得见 —— 粘贴框、提取按钮、隐私与确认口径都在", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PAGE);
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const t = textOf(r.html(() => createElement(MemoryRouter, null, createElement(AiPageProvider, null, createElement(mod.StrategyScreen, null))), {}));
    assert.match(t, /从策略文档导入/);
    assert.match(t, /提取规则/);
    assert.match(t, /策略文档\(Markdown 或纯文本,最多 20 万字符\)/);
    // 口径:交给谁解析、要经确认才进表单、私人数据不粘
    assert.match(t, /文档原文交给当前接入的 AI 解析,只提取门槛与权重/);
    assert.match(t, /不是买卖建议,不含目标价与择时/);
    assert.match(t, /要经你点「填入表单」才进下方表单,不会自动保存、也不会自动开始筛选/);
    assert.match(t, /不要粘持仓、成交等私人数据/);
  });
});
// ────────────────────────── 策略列表(台账 strategy 种类) ──────────────────────────

test("savedStrategyFrom:台账记录换成保存的策略;form 坏的退回默认;缺 id 或名字空返回 null", () => {
  const s = savedStrategyFrom({ id: "strategy-1", name: " 红利低波 ", form: { universe: "watch", top_n: "20" }, note: "股息+低波", updated_at: "2026-12-10T02:00:00.000Z" });
  assert.ok(s);
  assert.equal(s!.name, "红利低波");
  assert.equal(s!.note, "股息+低波");
  assert.equal(s!.form.top_n, "20");
  assert.equal(s!.updated_at, "2026-12-10T02:00:00.000Z");
  const bad = savedStrategyFrom({ id: "strategy-2", name: "坏记录", form: "不是对象", updated_at: "" });
  assert.deepEqual(bad!.form, defaultForm(), "form 坏了退回默认,不弄崩页面");
  assert.equal(bad!.note, undefined);
  assert.equal(savedStrategyFrom({ name: "没 id", form: {} }), null);
  assert.equal(savedStrategyFrom({ id: "strategy-3", name: "   ", form: {} }), null);
});

test("我的策略:列表看得见 —— 名称、载入/删除、另存为新;选中那条标「正在编辑」并给「覆盖」", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PAGE);
    const strategies: SavedStrategy[] = [
      { id: "strategy-1", name: "红利低波", form: defaultForm(), raw: {}, updated_at: "2026-12-10T02:00:00.000Z" },
      { id: "strategy-2", name: "高股息", form: defaultForm(), raw: {}, updated_at: "2026-12-09T02:00:00.000Z" },
    ];
    const html = r.html(mod.StrategyLibrary, {
      strategies, selectedId: "strategy-1", busy: false, error: "", nameDraft: "红利低波",
      setNameDraft: () => {}, onLoad: () => {}, onOverwrite: () => {}, onSaveAs: () => {}, onDelete: () => {},
    });
    const t = textOf(html);
    assert.match(t, /我的策略/);
    assert.match(t, /红利低波/);
    assert.match(t, /高股息/);
    assert.match(t, /正在编辑/, "选中的那条要标出来");
    assert.match(t, /载入/);
    assert.match(t, /删除/);
    assert.match(t, /另存为新策略/);
    assert.match(t, /覆盖「红利低波」/, "选中时才给覆盖,按钮上写清覆盖哪条");
    // 口径:存哪、跨浏览器、载入不自动筛选、不是买卖建议的私人数据
    assert.match(t, /策略存在本机服务里,跨浏览器可用/);
    assert.match(t, /载入只把条件填进下方表单,点「开始筛选」才按它取数/);
    assert.ok(html.includes("存于"), "每条给保存时间");
  });
});

test("我的策略:空列表给保存引导;没有选中时不给「覆盖」;名称空着另存禁用;出错原因原样显示", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PAGE);
    const base = {
      strategies: [] as SavedStrategy[], selectedId: null, busy: false, nameDraft: "",
      setNameDraft: () => {}, onLoad: () => {}, onOverwrite: () => {}, onSaveAs: () => {}, onDelete: () => {},
    };
    const html = r.html(mod.StrategyLibrary, { ...base, error: "" });
    const t = textOf(html);
    assert.match(t, /还没有存过的策略/);
    assert.match(t, /调好下面的表单,起个名字点「另存为新策略」/);
    assert.ok(!t.includes("覆盖「"), "没有选中的策略时不该有覆盖按钮");
    assert.ok(html.includes("另存为新策略"), "另存按钮在");
    assert.ok(/disabled/.test(html), "名称空着时另存禁用");
    const t2 = textOf(r.html(mod.StrategyLibrary, { ...base, error: "台账被占用超过 30 秒(持有者进程 123)" }));
    assert.match(t2, /台账被占用超过 30 秒/, "后端原因原样显示,不吞成「连接失败」");
  });
});

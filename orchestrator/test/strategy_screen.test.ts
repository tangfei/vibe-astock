// 策略筛选:规则解析(默认 / 覆盖 / 越界报错);地区与股东性质代理映射;门槛三态纪律(缺数据不当不满足);
// 打分维度缺分归一;深筛信封解析(股息 TTM / 连续年数 / 分红率 / 现金流 / 负债 / 地区 / 股东性质);
// 整条链路:全过的排前、PE 不过的不深筛、国债缺 → 利差缺数据、深筛上限截断、从没分红判不满足不是缺数据。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { detectPython } from "../src/init.ts";
import { ledgerUpsert, ServiceError, type ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";
import {
  controllerStateOf, deepIndicatorsOf, DEFAULT_RULES, gatesOf, parseStrategyRules, regionClusterOf, refsOf, scoresOf, strategyScreen,
  tier1GateStates, totalsOf, totalShown, verdictOfGates, type DeepBundle, type StockIndicators,
} from "../src/finance/strategy_screen.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const NOW = new Date("2026-12-10T06:00:00Z"); // 北京时间 2026-12-10 14:00;TTM 窗口 2025-12-10..2026-12-10
const bad = (e: unknown) => e instanceof ServiceError && e.code === "bad_query";

// ────────────────────────── 纯计算 ──────────────────────────

test("规则解析:缺省用默认;覆盖逐项合并;坏 JSON / 越界 / 全 0 权重直接报错", () => {
  assert.deepEqual(parseStrategyRules(undefined), DEFAULT_RULES);
  assert.deepEqual(parseStrategyRules(""), DEFAULT_RULES);
  const r = parseStrategyRules(JSON.stringify({ gates: { pe_max: 30, div_yield_min: 5, regions: ["京津冀"] }, scoring: { weights: { spread: 40 }, dividend_tax_pct: 0 }, top_n: 10, deep_cap: 20 }));
  assert.equal(r.gates.pe_max, 30);
  assert.equal(r.gates.div_yield_min, 5);
  assert.deepEqual(r.gates.regions, ["京津冀"]);
  assert.equal(r.scoring.weights.spread, 40);
  assert.equal(r.scoring.weights.valuation, 20, "没改的权重用默认");
  assert.equal(r.scoring.dividend_tax_pct, 0);
  assert.equal(r.top_n, 10);
  assert.equal(r.deep_cap, 20);
  assert.equal(r.gates.spread_min_pp, DEFAULT_RULES.gates.spread_min_pp);
  // null = 关掉这道门
  assert.equal(parseStrategyRules(JSON.stringify({ gates: { pe_max: null, debt_max: 0.7 } })).gates.pe_max, null);
  assert.equal(parseStrategyRules(JSON.stringify({ gates: { debt_max: 0.7 } })).gates.debt_max, 0.7);
  assert.throws(() => parseStrategyRules("{坏"), bad);
  assert.throws(() => parseStrategyRules("[]"), bad);
  assert.throws(() => parseStrategyRules(JSON.stringify({ gates: { pe_max: "abc" } })), bad);
  assert.throws(() => parseStrategyRules(JSON.stringify({ gates: { pe_max: 1e6 } })), bad);
  assert.throws(() => parseStrategyRules(JSON.stringify({ gates: { regions: ["东北"] } })), /东北|区域只认/, "不认识的区域报错");
  assert.throws(() => parseStrategyRules(JSON.stringify({ scoring: { weights: { spread: 0, valuation: 0, dividend: 0, cashflow: 0, reform: 0, region_liquidity: 0 } } })), bad);
  assert.throws(() => parseStrategyRules(JSON.stringify({ top_n: 0 })), bad);
  assert.throws(() => parseStrategyRules(JSON.stringify({ top_n: 2.5 })), bad);
});

test("代理映射:省级名直接映射三大区域;只有大区名时按宽口径;境外 / 空 → 不命中", () => {
  assert.equal(regionClusterOf("北京"), "京津冀");
  assert.equal(regionClusterOf("河北省"), "京津冀");
  assert.equal(regionClusterOf("上海"), "长三角");
  assert.equal(regionClusterOf("广东"), "珠三角");
  assert.equal(regionClusterOf("华东"), "长三角");
  assert.equal(regionClusterOf("华北"), "京津冀");
  assert.equal(regionClusterOf("华南"), "珠三角");
  assert.equal(regionClusterOf("境外"), null);
  assert.equal(regionClusterOf("东北"), null);
  assert.equal(regionClusterOf(""), null);
  assert.equal(controllerStateOf(["安徽省人民政府国有资产监督管理委员会"]).state, true);
  assert.equal(controllerStateOf(["河北省政府国有资产监督管理委员会"]).state, true);
  assert.equal(controllerStateOf(["东莞市人民政府国有资产监督管理委员会"]).state, true);
  assert.equal(controllerStateOf(["俞锋"], "000672").state, false);
  assert.equal(controllerStateOf(["叶华能"], "000690").state, false);
  assert.equal(controllerStateOf(["新任主体"], "000690").state, null);
  assert.equal(controllerStateOf(["某国有投资公司"]).state, null);
  assert.equal(controllerStateOf([]).state, null);
});

const mkInd = (over: Partial<StockIndicators> = {}): StockIndicators => ({
  name: "样本甲", price: 100, pe_ttm: 10, pb: 0.9, market_cap_yi: 500, amount_yi: 6, turnover_pct: 1,
  st: false, halted: false, div_dps_ttm: 5, div_yield_ttm: 5, div_yield_after_tax: 4.5, spread_pp: 2.8,
  div_years: 3, payout: 0.83, cfo_years: 3, cfo_np: 1.0, debt_ratio: 0.6,
  div_dps_fy: 5, div_fy: "2025", eps_fy: 6, np_latest: 8e9, cfo_latest: 8e9, annual_periods: 3,
  cfo_np_q: 1, cfo_np_q_period: "2025-12-31", bond_10y: 1.7,
  top_region: "华东", top_region_share: 0.6, region_hit: true, controller_nature: "国有法人", controller_state: true,
  ...over,
});

test("硬门槛:三态纪律 —— 不满足才排除,缺数据单独一组;成交额 0 是缺数据不是不满足;关掉的门不出现", () => {
  const rules = DEFAULT_RULES;
  const all = gatesOf(mkInd(), rules);
  assert.equal(verdictOfGates(all), "met");
  assert.equal(all.length, 11, "debt_max 默认 null → 负债门不出现");
  assert.ok(all.every((g) => g.state === "met"));

  const st = gatesOf(mkInd({ st: true, name: "*ST样本" }), rules).find((g) => g.id === "st")!;
  assert.equal(st.state, "unmet");
  assert.equal(verdictOfGates(gatesOf(mkInd({ st: true }), rules)), "unmet");
  assert.equal(verdictOfGates(gatesOf(mkInd({ st: null }), rules)), "missing", "没取到简称 → 缺数据");
  assert.equal(gatesOf(mkInd({ amount_yi: 0 }), rules).find((g) => g.id === "amount")!.state, "missing", "当天没有成交记缺数据");
  assert.equal(gatesOf(mkInd({ amount_yi: 0.4 }), rules).find((g) => g.id === "amount")!.state, "unmet");
  assert.equal(gatesOf(mkInd({ pe_ttm: -5 }), rules).find((g) => g.id === "pe")!.state, "unmet", "亏损的市盈率是不满足");
  assert.equal(gatesOf(mkInd({ pe_ttm: 16 }), rules).find((g) => g.id === "pe")!.state, "unmet");
  assert.equal(gatesOf(mkInd({ spread_pp: null, div_yield_ttm: null }), rules).find((g) => g.id === "spread")!.shown, "股息率没算出来");
  assert.equal(gatesOf(mkInd({ region_hit: false }), rules).find((g) => g.id === "region")!.state, "unmet");
  assert.equal(gatesOf(mkInd({ controller_state: null, controller_nature: "投资公司" }), rules).find((g) => g.id === "controller")!.state, "missing");
  assert.equal(gatesOf(mkInd({ cfo_np: 2, np_latest: -15 }), rules).find((g) => g.id === "cfo_np")!.state, "unmet");
  const unrestricted = parseStrategyRules(JSON.stringify({ gates: { regions: [] } }));
  assert.deepEqual(unrestricted.gates.regions, []);
  assert.equal(gatesOf(mkInd({ region_hit: null }), unrestricted).some((g) => g.id === "region"), false);
  assert.equal(scoresOf(mkInd({ region_hit: null, amount_yi: 2 }), unrestricted).find((s) => s.id === "region_liquidity")?.score, 10);
  // 关掉的门不出现
  const off = gatesOf(mkInd(), { ...DEFAULT_RULES, gates: { ...DEFAULT_RULES.gates, pe_max: null, controller_state: false, exclude_st: false } });
  assert.deepEqual(off.map((g) => g.id).sort(), ["amount", "cfo_np", "cfo_years", "div_years", "div_yield", "payout", "region", "spread"]);
  // 每条门槛都写来源
  assert.ok(all.every((g) => g.source.length > 1));
});

test("本年度中期分红进入 TTM，年度分红率配对最近完整年报", () => {
  const envs = {
    em_dividend_history: { status: "ok", evidence: [
      { field: "dividend_pretax_per_10_shares", value: 2, period: "2026-09-01", note: "报告期=2026-06-30" },
      { field: "dividend_pretax_per_10_shares", value: 3, period: "2026-05-01", note: "报告期=2025-12-31" },
    ] },
    sina_income_statement: { status: "ok", evidence: [
      { field: "eps_basic", value: 1, unit: "元/股", period: "2025-12-31" },
      { field: "eps_basic", value: 0.5, unit: "元/股", period: "2026-06-30" },
    ] },
  };
  const result = deepIndicatorsOf({ envs, fails: [] }, DEFAULT_RULES, new Date("2026-12-14T09:00:00Z"));
  assert.equal(result.div_fy, "2025");
  assert.equal(result.payout, 0.3);
  assert.equal(result.div_dps_ttm, 0.5);
});

test("打分:利差按 2pp 封顶;估值 PB≤1 与 PE≤15 各半分;改革催化恒缺;缺分维度归一到 100", () => {
  const scores = scoresOf(mkInd(), DEFAULT_RULES);
  const by = (id: string) => scores.find((s) => s.id === id)!;
  assert.equal(by("spread").score, 25, "利差 2.8pp ≥ 2 → 满分");
  assert.equal(scoresOf(mkInd({ spread_pp: 1.0 }), DEFAULT_RULES).find((s) => s.id === "spread")!.score, 12.5);
  assert.equal(scoresOf(mkInd({ spread_pp: 0.5 }), DEFAULT_RULES).find((s) => s.id === "spread")!.score, 6.25);
  assert.equal(by("valuation").score, 20, "PB 0.9 与 PE 10 都满分");
  assert.equal(scoresOf(mkInd({ pb: 1.5, pe_ttm: 20 }), DEFAULT_RULES).find((s) => s.id === "valuation")!.score, 10, "PB 1.5 → 5 分;PE 20 → 5 分");
  assert.equal(by("dividend").score, 20);
  assert.equal(scoresOf(mkInd({ div_years: 1.5, payout: 0.15 }), DEFAULT_RULES).find((s) => s.id === "dividend")!.score, 10);
  assert.equal(by("cashflow").score, 15);
  assert.equal(scoresOf(mkInd({ cfo_years: 2, cfo_np: 0.4 }), DEFAULT_RULES).find((s) => s.id === "cashflow")!.score, 8.75);
  assert.equal(by("reform").score, null, "改革催化没有数据源");
  assert.equal(by("region_liquidity").score, 10, "区域命中 5 + 成交额 6 亿 → 5");
  assert.equal(scoresOf(mkInd({ region_hit: false, amount_yi: 1 }), DEFAULT_RULES).find((s) => s.id === "region_liquidity")!.score, 2.5);
  // 每个维度都带算式
  assert.ok(scores.every((s) => s.formula.length > 2));

  const t = totalsOf(scoresOf(mkInd(), DEFAULT_RULES));
  assert.equal(t.out_of, 90, "默认仅启用有数据契约的 90 分权重");
  assert.equal(t.total, 100);
  assert.deepEqual(t.missing, []);
  assert.equal(totalShown(t), "100.0 / 100");
  const partial = totalsOf(scores.map((s) => s.id === "reform" ? { ...s, weight: 10 } : s));
  assert.equal(partial.total, null);
  assert.equal(partial.coverage, 90);
  assert.equal(totalShown(partial), "部分得分 90.0 / 90（覆盖 90.0% 权重）");
  const t2 = totalsOf(scoresOf(mkInd({ spread_pp: null, pb: null, pe_ttm: null, payout: null, cfo_years: null, cfo_np: null, region_hit: null }), DEFAULT_RULES));
  assert.equal(t2.total, null);
  assert.equal(t2.out_of, 0);
  assert.equal(totalShown(t2), "无可计分数据");
});

test("行情层门槛:ST / 成交额 / 市盈率三条决定谁进深筛", () => {
  const rules = DEFAULT_RULES;
  assert.deepEqual(tier1GateStates({ st: false, amount_yi: 6, pe_ttm: 10, name: "甲" }, rules), ["met", "met", "met"]);
  assert.ok(tier1GateStates({ st: true, amount_yi: 6, pe_ttm: 10, name: "*ST甲" }, rules).includes("unmet"));
  assert.ok(tier1GateStates({ st: false, amount_yi: 0.4, pe_ttm: 10, name: "甲" }, rules).includes("unmet"));
  assert.ok(tier1GateStates({ st: false, amount_yi: 0, pe_ttm: 10, name: "甲" }, rules).includes("missing"));
  assert.ok(tier1GateStates({ st: null, amount_yi: null, pe_ttm: null, name: "" }, rules).every((s) => s === "missing"));
  assert.equal(tier1GateStates({ st: false, amount_yi: 6, pe_ttm: null, name: "甲" }, rules).length, 3, "市盈率没取到也占一条(记缺数据)");
  assert.equal(tier1GateStates({ st: false, amount_yi: 6, pe_ttm: 10, name: "甲" }, { ...rules, gates: { ...rules.gates, pe_max: null } }).length, 2, "pe_max null 时市盈率门不出现");
});

// ────────────────────────── 深筛信封解析 ──────────────────────────

const divEnv = (rows: { dps10: number; ex: string; fy: string }[]) => ({
  status: "ok",
  evidence: [
    ...rows.map((r, i) => ({ field: "dividend_pretax_per_10_shares", value: r.dps10, unit: "元/10股", record_key: `${r.ex}|${i}|${r.fy}`, period: r.ex, note: `进度=执行;报告期=${r.fy}-12-31;源字段 PRETAX_BONUS_RMB 口径` })),
    { field: "dividend_record_count", value: rows.length, unit: "次", period: rows.length ? `${rows[0]!.ex}..${rows[rows.length - 1]!.ex}` : "2026-12-10" },
  ],
});
const sinaEnv = (field: string, periods: Record<string, number>) => ({ status: "ok", evidence: Object.entries(periods).map(([p, v]) => ({ field, value: v, unit: "元", period: p, note: `科目「${field}」原值` })) });
const mainEnv = (regions: { name: string; share: number }[]) => ({ status: "ok", evidence: regions.map((r) => ({ field: "main_business_sales_share", value: r.share, unit: "小数", record_key: `2025-12-31|按地区|${r.name}`, period: "2025-12-31", note: `2025年报 按地区:${r.name}` })) });
const holderEnv = (nature: string | null) => ({ status: nature === null ? "failed" : "ok", reason: nature === null ? "实控人名单为空" : undefined, evidence: nature === null ? [] : [{ field: "actual_controller_name", value: nature, unit: "text", record_key: "controller|1" }] });

test("深筛解析:股息 TTM 按除息日窗口;连续年数断年即停;分红率按最近分红年度;现金流 / 负债 / 地区 / 性质各就各位", () => {
  const bundle: DeepBundle = {
    envs: {
      em_dividend_history: divEnv([
        { dps10: 50, ex: "2026-06-15", fy: "2025" },
        { dps10: 45, ex: "2025-06-20", fy: "2024" },
        { dps10: 40, ex: "2024-06-18", fy: "2023" },
      ]),
      sina_cashflow: sinaEnv("cfo", { "2025-12-31": 8e9, "2024-12-31": 7e9, "2023-12-31": 6e9, "2026-09-30": 5e9 }),
      sina_income_statement: { status: "ok", evidence: [
        { field: "net_profit_parent", value: 8e9, unit: "元", period: "2025-12-31", note: "lrb" },
        { field: "eps_basic", value: 6, unit: "元/股", period: "2025-12-31", note: "lrb" },
        { field: "net_profit_parent", value: 7e9, unit: "元", period: "2024-12-31", note: "lrb" },
        { field: "eps_basic", value: 5.5, unit: "元/股", period: "2024-12-31", note: "lrb" },
        { field: "net_profit_parent", value: 6e9, unit: "元", period: "2023-12-31", note: "lrb" },
        { field: "eps_basic", value: 5, unit: "元/股", period: "2023-12-31", note: "lrb" },
      ] },
      sina_balance_sheet: { status: "ok", evidence: [
        { field: "total_liabilities", value: 6e10, unit: "元", period: "2026-06-30", note: "fzb" },
        { field: "total_assets", value: 1e11, unit: "元", period: "2026-06-30", note: "fzb" },
      ] },
      em_main_business: mainEnv([{ name: "华东", share: 0.6 }, { name: "境外", share: 0.3 }]),
      em_actual_controllers: holderEnv("安徽省国资委"),
    },
    fails: [],
  };
  const ind = deepIndicatorsOf(bundle, DEFAULT_RULES, NOW);
  assert.equal(ind.div_dps_ttm, 5, "TTM 窗口 2025-12-10..2026-12-10 只有 2026-06-15 那次:50 / 10 股");
  assert.equal(ind.div_years, 3);
  assert.equal(ind.payout, 5 / 6, "最近分红年度 2025:每股 5 元 ÷ 每股收益 6 元");
  assert.equal(ind.cfo_years, 3, "年报期取 3 个:2025 / 2024 / 2023,都为正");
  assert.equal(ind.cfo_np, 1, "最近年报期 2025:8e9 / 8e9");
  assert.equal(ind.debt_ratio, 0.6);
  assert.equal(ind.top_region, "华东");
  assert.equal(ind.region_hit, true);
  assert.equal(ind.controller_nature, "安徽省国资委");
  assert.equal(ind.controller_state, true);

  // 断年即停;窗口外的分红不计入 TTM(全在窗口外 → 0,不是缺)
  const gapYears = deepIndicatorsOf({ envs: { em_dividend_history: divEnv([{ dps10: 50, ex: "2026-06-15", fy: "2025" }, { dps10: 40, ex: "2024-06-18", fy: "2023" }]) }, fails: [] }, DEFAULT_RULES, NOW);
  assert.equal(gapYears.div_years, 1, "2024 没有分红,从 2025 往前数到 1 就停");
  // 从没分红:count=0 → 0 年、TTM 股息 0,是真值不是缺
  const never = deepIndicatorsOf({ envs: { em_dividend_history: divEnv([]) }, fails: [] }, DEFAULT_RULES, NOW);
  assert.equal(never.div_years, 0);
  assert.equal(never.div_dps_ttm, 0);
  // 端点失败 → 对应指标缺数据
  const failed = deepIndicatorsOf({ envs: { em_dividend_history: { status: "failed", reason: "x" }, em_main_business: { status: "failed", reason: "y" }, em_actual_controllers: holderEnv(null) }, fails: [] }, DEFAULT_RULES, NOW);
  assert.equal(failed.div_years, null);
  assert.equal(failed.region_hit, null, "没有地区行 → 缺数据");
  assert.equal(failed.controller_state, null);
  // 地区不命中:第一名是境外
  const abroad = deepIndicatorsOf({ envs: { em_main_business: mainEnv([{ name: "境外", share: 0.5 }, { name: "华东", share: 0.4 }]) }, fails: [] }, DEFAULT_RULES, NOW);
  assert.equal(abroad.region_hit, false);
  // 股东性质解析不出 → 缺数据
  assert.equal(deepIndicatorsOf({ envs: { em_top10_free_holders: holderEnv("安徽省国资委") }, fails: [] }, DEFAULT_RULES, NOW).controller_state, null);
});

// ────────────────────────── 整条链路(假取数器) ──────────────────────────

const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
sym=a[a.index('--symbol')+1] if '--symbol' in a else ''
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'sym':sym,'args':args})+'\n')
# flaky:指定 (sym, ep) 的第一次调用失败(模拟间歇断连),之后的调用正常
fl=cfg.get('flaky',{}).get(sym,[])
if ep in fl:
  n=0
  for l in open('calls.log'):
    if l.strip():
      d=json.loads(l)
      if d['ep']==ep and d['sym']==sym: n+=1
  if n<=1: failed('间歇断连(第一次)')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env): print(json.dumps(env)); sys.exit(0)
def failed(reason): done({'status':'failed','reason':reason,'evidence':[]})
if ep=='tx_quotes_batch':
  codes=args['codes']
  if any(c in cfg.get('fail_codes',[]) for c in codes): failed('HTTP 502 Bad Gateway')
  ev=[]
  for c in codes:
    f=cfg.get('quotes',{}).get(c)
    if f is None: continue
    k=('sh' if c[0]=='6' else 'sz')+c
    ev+=[{'record_key':k,'field':x,'value':v,'note':f.get('security_name','')+'('+k+')','period':'2026-12-10'} for x,v in f.items()]
  st=[('sh' if c[0]=='6' else 'sz')+c for c in codes if c in cfg.get('stale',[])]
  done({'status':'ok','evidence':ev,'extra':{'stale':st}})
if ep=='chinabond_yield_curve':
  b=cfg.get('bond')
  if not b or b.get('fail'): failed('中债收益率曲线为空(区间内无交易日)')
  done({'status':'ok','evidence':[{'field':'yield_10y','value':b['v10'],'unit':'%','record_key':'chinabond:中债国债收益率曲线','period':b.get('date','2026-12-09'),'note':'曲线=中债国债收益率曲线'}],'extra':{'curves':['中债国债收益率曲线']}})
if ep=='em_dividend_history':
  rows=cfg.get('div',{}).get(sym)
  if rows is None: failed('分红送转为空(源里没有这只股票的分红记录)')
  ev=[{'field':'dividend_pretax_per_10_shares','value':r['dps10'],'unit':'元/10股','record_key':f"{r['ex']}|{i}|{r.get('fy','')}",'period':r['ex'],'note':f"进度=执行;报告期={r.get('fy','')}-12-31;源字段 PRETAX_BONUS_RMB 口径"} for i,r in enumerate(rows)]
  ev.append({'field':'dividend_record_count','value':len(ev),'unit':'次','period':(rows[0]['ex']+'..'+rows[-1]['ex']) if rows else '2026-12-10'})
  done({'status':'ok','evidence':ev})
if ep=='sina_cashflow':
  s=cfg.get('cfo',{}).get(sym,{})
  ev=[{'field':'cfo','value':v,'unit':'元','period':p,'note':'新浪 llb 科目原值'} for p,v in sorted(s.items())]
  done({'status':'ok' if ev else 'failed','reason':None if ev else '新浪 llb 为空','evidence':ev})
if ep=='sina_income_statement':
  s=cfg.get('lrb',{}).get(sym,{})
  ev=[]
  for p,f in sorted(s.items()):
    if f.get('np') is not None: ev.append({'field':'net_profit_parent','value':f['np'],'unit':'元','period':p,'note':'新浪 lrb'})
    if f.get('eps') is not None: ev.append({'field':'eps_basic','value':f['eps'],'unit':'元/股','period':p,'note':'新浪 lrb'})
  done({'status':'ok' if ev else 'failed','reason':None if ev else '新浪 lrb 为空','evidence':ev})
if ep=='sina_balance_sheet':
  s=cfg.get('fzb',{}).get(sym,{})
  ev=[]
  for p,f in sorted(s.items()):
    if f.get('liab') is not None: ev.append({'field':'total_liabilities','value':f['liab'],'unit':'元','period':p,'note':'新浪 fzb'})
    if f.get('assets') is not None: ev.append({'field':'total_assets','value':f['assets'],'unit':'元','period':p,'note':'新浪 fzb'})
  done({'status':'ok' if ev else 'failed','reason':None if ev else '新浪 fzb 为空','evidence':ev})
if ep=='em_main_business':
  rows=cfg.get('mainop',{}).get(sym)
  if rows is None: failed('主营构成为空(源里没有这只股票的主营构成)')
  ev=[{'field':'main_business_sales_share','value':r['share'],'unit':'小数','record_key':'2025-12-31|按地区|'+r['name'],'period':'2025-12-31','note':'2025年报 按地区:'+r['name']} for r in rows]
  done({'status':'ok' if ev else 'failed','reason':None if ev else '主营构成没有地区行','evidence':ev})
if ep=='em_actual_controllers':
  nat=cfg.get('holders',{}).get(sym)
  if nat is None: failed('实际控制人名单为空')
  done({'status':'ok','evidence':[{'field':'actual_controller_name','value':nat,'unit':'text','record_key':'controller|1'}]})
failed('unknown endpoint')
`;

interface Cfg {
  quotes?: Record<string, Record<string, unknown>>; fail_codes?: string[]; stale?: string[];
  bond?: { v10: number; date?: string } | { fail: true } | null;
  div?: Record<string, { dps10: number; ex: string; fy: string }[]>;
  cfo?: Record<string, Record<string, number>>;
  lrb?: Record<string, Record<string, { np?: number; eps?: number }>>;
  fzb?: Record<string, Record<string, { liab?: number; assets?: number }>>;
  mainop?: Record<string, { name: string; share: number }[]>;
  holders?: Record<string, string>;
  /** sym → 第一次调用失败的端点列表(重试测试用) */
  flaky?: Record<string, string[]>;
}

function fakeCtx(): ServiceContext & { setCfg(c: Cfg): void; calls(): { ep: string; sym: string; args: Record<string, unknown> }[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "vra-strategy-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE);
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot);
  return {
    repoRoot: repo, dataRoot, python: PY, node: process.execPath,
    setCfg: (c) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c)),
    calls: () => { try { return fs.readFileSync(path.join(repo, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } },
  };
}

type Ctx = ReturnType<typeof fakeCtx>;

/** 三只样本:甲全过、乙市盈率 30 不过、丙行情层过但深筛被上限截住 */
function baseCfg(): Cfg {
  const q = (over: Record<string, unknown>) => ({ security_name: "", price: 100, pe_ttm: 10, pb: 0.9, market_cap: 500, turnover_amount: 60000, turnover_rate: 1, ...over });
  return {
    quotes: {
      "600001": { ...q({}), security_name: "样本甲" },
      "600002": { ...q({ pe_ttm: 30 }), security_name: "样本乙" },
      "600003": { ...q({}), security_name: "样本丙" },
    },
    bond: { v10: 1.7, date: "2026-12-09" },
    div: {
      "600001": [{ dps10: 50, ex: "2026-06-15", fy: "2025" }, { dps10: 45, ex: "2025-06-20", fy: "2024" }, { dps10: 40, ex: "2024-06-18", fy: "2023" }],
      "600003": [{ dps10: 60, ex: "2026-07-01", fy: "2025" }],
    },
    cfo: { "600001": { "2025-12-31": 8e9, "2024-12-31": 7e9, "2023-12-31": 6e9 }, "600003": { "2025-12-31": 9e9, "2024-12-31": 8e9, "2023-12-31": 7e9 } },
    lrb: { "600001": { "2025-12-31": { np: 8e9, eps: 6 }, "2024-12-31": { np: 7e9, eps: 5.5 }, "2023-12-31": { np: 6e9, eps: 5 } }, "600003": { "2025-12-31": { np: 9e9, eps: 7 } } },
    fzb: { "600001": { "2026-06-30": { liab: 6e10, assets: 1e11 } }, "600003": { "2026-06-30": { liab: 3e10, assets: 1e11 } } },
    mainop: { "600001": [{ name: "华东", share: 0.6 }, { name: "境外", share: 0.3 }], "600003": [{ name: "广东", share: 0.7 }] },
    holders: { "600001": "安徽省国资委", "600003": "待核实主体" },
  };
}

const run = (ctx: ServiceContext, query: Record<string, string> = {}) => strategyScreen(ctx, { universe: "watch", ...query }, new AbortController().signal, NOW);
const withWatch = (ctx: Ctx, codes: [string, string][]) => { for (const [symbol, name] of codes) ledgerUpsert(ctx, { kind: "watch", record: { symbol, name } }); };

test("视图已注册:策略筛选", () => {
  assert.ok(listViews().some((v) => v.id === "strategy_screen" && v.label === "策略筛选"));
});

test("整条链路:全过的排前并给满分口径;PE 不过的不深筛;前 N 只按总分", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(baseCfg());
    withWatch(ctx, [["600003", "样本丙"], ["600001", "样本甲"], ["600002", "样本乙"]]);
    const r = await run(ctx);
    assert.deepEqual(r.universe, { id: "watch", label: "我的自选", size: 3, as_of: null, source: "我的台账" });
    assert.equal(r.benchmark.bond_10y, 1.7);
    assert.equal(r.benchmark.as_of, "2026-12-09");
    // 甲:met,总分 100(缺改革催化按 90 归一)
    const a = r.rows.find((x) => x.symbol === "600001")!;
    assert.equal(a.verdict, "met");
    assert.equal(a.total, 100);
    assert.equal(a.total_shown, "100.0 / 100");
    assert.equal(a.ind.div_yield_ttm, 5, "TTM 每股 5 元 ÷ 现价 100");
    assert.equal(a.ind.div_yield_after_tax, 4.5, "税后 = 5% × 0.9");
    assert.equal(a.ind.spread_pp, 2.8, "利差 = 4.5 − 1.7");
    assert.equal(a.ind.region_hit, true, "华东 ≈ 长三角");
    assert.equal(a.ind.controller_state, true);
    assert.equal(a.ind.payout, 5 / 6);
    // 乙:PE 30 → 行情层就不过,不深筛(6 个深筛端点一次都不调)
    const b = r.rows.find((x) => x.symbol === "600002")!;
    assert.equal(b.verdict, "unmet");
    assert.equal(b.deep, false);
    assert.equal(b.gates.find((g) => g.id === "pe")!.state, "unmet");
    assert.equal(b.gates.find((g) => g.id === "div_yield")!.state, "missing", "没深筛的深度门槛记缺数据");
    // 丙:行情层过了要深筛,但只分红 1 年 + 股东性质是自然人 → 有不满足
    const c = r.rows.find((x) => x.symbol === "600003")!;
    assert.equal(c.verdict, "unmet");
    assert.equal(c.deep, true);
    assert.equal(c.gates.find((g) => g.id === "div_years")!.state, "unmet");
    assert.equal(c.gates.find((g) => g.id === "controller")!.state, "missing");
    assert.deepEqual(r.top, ["600001"], "全过的按总分取前 15(这里只有甲全过)");
    assert.equal(r.counts.met, 1);
    assert.equal(r.counts.unmet, 2);
    assert.equal(r.counts.missing, 0);
    assert.equal(r.deep.attempted, 2, "行情层过的两只都深筛");
    const deepCalls = ctx.calls().filter((c2) => ["em_dividend_history", "sina_cashflow", "sina_income_statement", "sina_balance_sheet", "em_main_business", "em_actual_controllers"].includes(c2.ep));
    assert.equal(deepCalls.length, 12, "甲、丙各 6 个端点,乙一次都不调");
    assert.ok(deepCalls.every((c2) => c2.sym === "600001" || c2.sym === "600003"));
    // 口径、清单、风险、ETF 说明、措辞都在
    assert.ok(r.calibers.length >= 6);
    assert.equal(r.checklist.length, 5);
    assert.equal(r.risks.length, 5);
    assert.match(r.etf_note, /561580/);
    assert.match(r.framing, /不是买卖建议/);
    assert.ok(r.sources.some((s) => s.includes("中债")));
  } finally { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); }
});

test("缺数据纪律:国债没取到 → 利差门槛与维度记缺数据并写缺口;分红历史失败 → 分红门槛缺数据", async () => {
  const ctx = fakeCtx();
  try {
    const cfg = baseCfg();
    cfg.bond = { fail: true };
    cfg.div = { "600003": [{ dps10: 60, ex: "2026-07-01", fy: "2025" }] }; // 甲的分红历史失败
    ctx.setCfg(cfg);
    withWatch(ctx, [["600001", "样本甲"]]);
    const r = await run(ctx);
    const a = r.rows.find((x) => x.symbol === "600001")!;
    assert.equal(a.gates.find((g) => g.id === "spread")!.state, "missing");
    assert.equal(a.gates.find((g) => g.id === "div_yield")!.state, "missing");
    assert.equal(a.verdict, "missing", "没有不满足、但有缺数据 → 缺数据组");
    assert.equal(a.scores.find((s) => s.id === "spread")!.score, null);
    assert.ok(r.gaps.some((g) => /10 年国债收益率没取到/.test(g)), JSON.stringify(r.gaps));
    assert.ok(r.gaps.some((g) => /分红送转没取到/.test(g)));
    assert.equal(r.benchmark.bond_10y, null);
  } finally { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); }
});

test("深筛上限:行情层过的多于 deep_cap → 截断写缺口,被截住的记缺数据", async () => {
  const ctx = fakeCtx();
  try {
    const cfg = baseCfg();
    cfg.holders = { "600001": "安徽省国资委", "600003": "东莞市国资委" };
    cfg.mainop = { "600001": [{ name: "华东", share: 0.6 }], "600003": [{ name: "广东", share: 0.7 }] };
    ctx.setCfg(cfg);
    withWatch(ctx, [["600001", "样本甲"], ["600003", "样本丙"], ["600002", "样本乙"]]);
    const r = await run(ctx, { rules: JSON.stringify({ deep_cap: 1 }) });
    assert.equal(r.deep.cap, 1);
    assert.equal(r.deep.attempted, 1);
    assert.equal(r.deep.truncated, true);
    assert.ok(r.gaps.some((g) => /深筛上限 1 只/.test(g)));
    const c = r.rows.find((x) => x.symbol === "600003")!;
    assert.equal(c.deep, false);
    assert.equal(c.gates.find((g) => g.id === "div_yield")!.state, "missing");
    assert.equal(c.verdict, "missing");
  } finally { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); }
});

test("从没分红是不满足不是缺数据;规则覆盖生效(pe_max 放宽、top_n、权重)", async () => {
  const ctx = fakeCtx();
  try {
    const cfg = baseCfg();
    cfg.div = { "600001": [], "600003": [{ dps10: 60, ex: "2026-07-01", fy: "2025" }, { dps10: 55, ex: "2025-07-01", fy: "2024" }, { dps10: 50, ex: "2024-07-01", fy: "2023" }] };
    cfg.holders = { "600001": "安徽省国资委", "600003": "东莞市国资委" };
    ctx.setCfg(cfg);
    withWatch(ctx, [["600001", "样本甲"], ["600003", "样本丙"], ["600002", "样本乙"]]);
    const r = await run(ctx, { rules: JSON.stringify({ gates: { pe_max: 40 }, top_n: 1, scoring: { weights: { spread: 40, valuation: 20, dividend: 20, cashflow: 10, reform: 5, region_liquidity: 5 } } }) });
    const a = r.rows.find((x) => x.symbol === "600001")!;
    assert.equal(a.ind.div_years, 0);
    assert.equal(a.ind.div_dps_ttm, 0);
    assert.equal(a.gates.find((g) => g.id === "div_yield")!.state, "unmet", "0% < 4%:真值不满足");
    assert.equal(a.gates.find((g) => g.id === "div_years")!.state, "unmet");
    assert.equal(a.verdict, "unmet");
    // 乙:PE 30 ≤ 40 → 行情层过了,深筛;分红只有 1 年 → 不满足
    const b = r.rows.find((x) => x.symbol === "600002")!;
    assert.equal(b.gates.find((g) => g.id === "pe")!.state, "met", "pe_max 40 放宽后 30 倍满足");
    assert.equal(b.deep, true);
    // 丙:全过,总分按新权重归一
    const c = r.rows.find((x) => x.symbol === "600003")!;
    assert.equal(c.verdict, "met");
    assert.equal(c.scores.find((s) => s.id === "spread")!.weight, 40);
    assert.deepEqual(r.top, [], "自定义规则启用无数据维度后，部分得分不能进入排名");
    assert.equal(r.rules.top_n, 1);
  } finally { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); }
});

test("坏查询:范围不存在、规则不是 JSON、权重全 0 都报 bad_query", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(baseCfg());
    await assert.rejects(run(ctx, { universe: "nope" }), bad);
    await assert.rejects(run(ctx, { rules: "{坏" }), bad);
    await assert.rejects(run(ctx, { rules: JSON.stringify({ scoring: { weights: { spread: 0, valuation: 0, dividend: 0, cashflow: 0, reform: 0, region_liquidity: 0 } } }) }), bad);
  } finally { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); }
});

// ────────────────────────── 反推与参考口径 ──────────────────────────

test("深筛解析(参考口径字段):年度每股分红 / 参照期每股收益 / 最近年报期利润与现金流 / 年报期个数 / 季度累计现金流比", () => {
  const ind = deepIndicatorsOf({ envs: {
    em_dividend_history: divEnv([{ dps10: 50, ex: "2026-06-15", fy: "2025" }]),
    sina_cashflow: sinaEnv("cfo", { "2025-12-31": 8e9, "2026-09-30": 5e9 }),
    sina_income_statement: { status: "ok", evidence: [
      { field: "net_profit_parent", value: 8e9, unit: "元", period: "2025-12-31", note: "lrb" },
      { field: "eps_basic", value: 6, unit: "元/股", period: "2025-12-31", note: "lrb" },
      { field: "net_profit_parent", value: 4e9, unit: "元", period: "2026-09-30", note: "lrb" },
    ] },
  }, fails: [] }, DEFAULT_RULES, NOW);
  assert.equal(ind.div_dps_fy, 5);
  assert.equal(ind.div_fy, "2025");
  assert.equal(ind.eps_fy, 6);
  assert.equal(ind.np_latest, 8e9, "最近年报期 2025");
  assert.equal(ind.cfo_latest, 8e9);
  assert.equal(ind.annual_periods, 1);
  assert.equal(ind.cfo_np_q, 1.25, "最近报告期 2026-09-30:5e9 / 4e9(累计口径)");
  assert.equal(ind.cfo_np_q_period, "2026-09-30");
});

test("门槛反推(need):不满足的门给「还差什么」的确定性算式;满足 / 缺数据的不给;没分红与从没分红写明", () => {
  const rules = DEFAULT_RULES;
  const g = (ind: StockIndicators, id: string) => gatesOf(ind, rules).find((x) => x.id === id)!;
  // 一致的弱样本:价 200、每股分红 5 → TTM 2.5% < 4%;税后 2.25% − 1.7 → 利差 0.55 < 1.5;PE 20 > 15
  const weak = mkInd({ price: 200, div_dps_ttm: 5, div_yield_ttm: 2.5, div_yield_after_tax: 2.25, spread_pp: 0.55, bond_10y: 1.7,
    pe_ttm: 20, div_years: 2, payout: 0.25, eps_fy: 6, cfo_years: 2, cfo_np: 0.5, np_latest: 8e9, region_hit: false });
  assert.match(g(weak, "pe").need!, /价格 ≤ 150 元/);
  assert.match(g(weak, "div_yield").need!, /价格要落到 ≤ 125 元/);
  assert.match(g(weak, "spread").need!, /税后股息率要到 ≥ 3\.20%/);
  assert.match(g(weak, "spread").need!, /价格要落到 ≤ 140\.63 元/);
  assert.equal(g(weak, "div_years").need, "还要连续分红 1 年");
  assert.match(g(weak, "payout").need!, /每股分红要到 ≥ 1\.80 元/);
  assert.equal(g(weak, "cfo_years").need, "还要 1 个年报期经营现金流为正");
  assert.match(g(weak, "cfo_np").need!, /经营现金流要到 ≥ 64 亿/);
  assert.match(g(weak, "region").need!, /收入占比最高的是 华东/);
  // 满足的不给;缺数据的不给(没数反推)
  assert.equal(g(mkInd(), "div_yield").need, undefined);
  assert.equal(g(mkInd({ div_dps_ttm: null, div_yield_ttm: null, div_dps_fy: null, div_yield_after_tax: null, spread_pp: null }), "div_yield").need, undefined);
  // TTM 为 0(近 12 个月没除息)但年度有分红:shown 写明,need 给每股分红反推
  const zero = g(mkInd({ price: 100, div_dps_ttm: 0, div_yield_ttm: 0, div_yield_after_tax: 0, spread_pp: -1.7, bond_10y: 1.7, div_dps_fy: 5, div_fy: "2025" }), "div_yield");
  assert.equal(zero.shown, "0%(近 12 个月没有除息日)");
  assert.match(zero.need!, /每股分红要到 ≥ 4 元/);
  // 从没分红:写明,不是「连续 0 年」
  assert.equal(g(mkInd({ div_years: 0 }), "div_years").shown, "从没分过现金红利");
  // 分红率缺数据的原因分开写
  assert.equal(g(mkInd({ payout: null, div_dps_fy: null, div_dps_ttm: null }), "payout").shown, "分红历史没取到");
  assert.equal(g(mkInd({ payout: null, div_dps_fy: 0, div_dps_ttm: 0 }), "payout").shown, "最近分红年度没有分红");
  assert.equal(g(mkInd({ payout: null, div_dps_fy: 5, div_dps_ttm: 5, eps_fy: null, div_fy: "2025" }), "payout").shown, "年度 2025 的每股收益没取到");
  assert.match(g(mkInd({ payout: null, div_dps_fy: 2, div_dps_ttm: 2, eps_fy: -1, div_fy: "2025" }), "payout").shown, /每股收益 -1 元\(≤ 0\)/);
  // 年报期不够 vs 现金流表没取到
  assert.equal(g(mkInd({ cfo_years: null, annual_periods: 1 }), "cfo_years").shown, "只取到 1 个年报期(门槛 3 期)");
  assert.equal(g(mkInd({ cfo_years: null, annual_periods: 0 }), "cfo_years").shown, "现金流量表没取到(可重取)");
});

test("参考口径(refs):TTM 为 0 但年度有分红、亏损年分红率、年报期不足 → 标注的复核参考,不替代门槛;几十年前的分红不算参考", () => {
  const rules = DEFAULT_RULES;
  const a = refsOf(mkInd({ div_yield_ttm: 0, div_yield_after_tax: 0, spread_pp: -1.7, div_dps_ttm: 0, div_dps_fy: 5, div_fy: "2025", price: 100 }), rules, NOW);
  assert.equal(a.length, 1);
  assert.match(a[0]!, /年度口径股息率约 5%/);
  assert.match(a[0]!, /不替代 TTM 门槛/);
  const b = refsOf(mkInd({ payout: null, div_dps_fy: 2, div_dps_ttm: 2, eps_fy: -1, div_fy: "2025" }), rules, NOW);
  assert.match(b.join("\n"), /亏损/);
  assert.match(b.join("\n"), /每股收益转正后按同口径再判/);
  const c = refsOf(mkInd({ cfo_years: null, cfo_np: null, annual_periods: 1, cfo_np_q: 1.25, cfo_np_q_period: "2026-09-30" }), rules, NOW);
  assert.equal(c.length, 1);
  assert.match(c[0]!, /累计口径/);
  assert.match(c[0]!, /2026-09-30/);
  assert.match(c[0]!, /不替代年报门槛/);
  assert.deepEqual(refsOf(mkInd(), rules, NOW), [], "都取得到时不给参考口径");
  // 上一次分红在 1996:年度口径股息率是噪音,不给( spark 实测撞到的形状)
  assert.deepEqual(refsOf(mkInd({ div_yield_ttm: 0, div_yield_after_tax: 0, spread_pp: -1.7, div_dps_ttm: 0, div_dps_fy: 0.15, div_fy: "1996", price: 9122 }), rules, NOW), []);
  assert.deepEqual(refsOf(mkInd({ payout: null, div_dps_fy: 0.15, div_dps_ttm: 0.15, eps_fy: -1, div_fy: "1996" }), rules, NOW), []);
});

test("深筛端点间歇失败自动重试一次:重试成功就不记缺口、指标照判;两次都失败才记", async () => {
  const ctx = fakeCtx();
  try {
    const cfg = baseCfg();
    cfg.flaky = { "600001": ["sina_cashflow"] };
    ctx.setCfg(cfg);
    withWatch(ctx, [["600001", "样本甲"]]);
    const r = await run(ctx);
    const a = r.rows.find((x) => x.symbol === "600001")!;
    assert.equal(a.deep, true);
    assert.equal(a.gates.find((g) => g.id === "cfo_years")!.state, "met", "重试拿到现金流 → 年报期门槛照判");
    assert.ok(!r.gaps.some((g2) => g2.includes("现金流量表没取到")), JSON.stringify(r.gaps));
    assert.equal(ctx.calls().filter((c2) => c2.ep === "sina_cashflow" && c2.sym === "600001").length, 2, "失败一次 + 重试一次");
  } finally { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); }
});

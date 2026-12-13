// 量化研究视图层:拥挤与趋同(quant_crowding)+ 资金与杠杆动向(quant_flows)+ 页面取数登记。
// 假取数器按端点给信封(协议同 fetch_endpoint.py);分位的历史累计用直接播种快照验证 cache_only 口径。
// 纪律:取不到的读数写明原因不填 0;样本不足写「样本不足(N=X)」;结构读数不是信号;不荐股。
// note 口径:结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e),历史频率读数、不是买卖建议。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { FINANCE_PAGE_QUERIES } from "../src/finance/page_queries.ts";
import { CROWDING_GAPS, quantCrowding } from "../src/finance/quant/crowding.ts";
import { FLOWS_GAPS, quantFlows } from "../src/finance/quant/flows.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { SNAPSHOT_SCHEMA, snapshotKey } from "../src/snapshot.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const NOW = new Date("2026-10-10T08:00:00Z"); // 北京时间当天 16:00 → today = 2026-10-10
const sig = () => new AbortController().signal;
const ANCHOR = "2026-10-09"; // 拥挤页当日值的数据日(extra.date)
type Call = { ep: string; sym: string; args: Record<string, unknown> };

// ── 假取数器:五个端点各按 cfg.json 给信封 ──
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
sym=a[a.index('--symbol')+1] if '--symbol' in a else ''
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'sym':sym,'args':args})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env,code=0): print(json.dumps(env,ensure_ascii=False)); sys.exit(code)
def crowd_env(spec,day):
  evs=[]
  for k,v in (spec.get('vals') or {}).items():
    if v is not None: evs.append({'field':k,'value':v,'unit':'','period':day})
  extra={'date':day}
  if spec.get('result') is not None: extra['result']=spec['result']
  deg=spec.get('degraded')
  done({'status':'partial' if deg else 'ok','extra':extra,'evidence':evs,**({'degraded':deg} if deg else {})},2 if deg else 0)
if ep=='quant_market_crowding':
  d=args.get('date') or ''
  if d in (cfg.get('crowd_fail') or []): done({'status':'failed','reason':'%s 通达信盘后包没取到'%d,'evidence':[]},3)
  spec=cfg.get('crowd',{}).get(d) if d else cfg.get('crowd_latest')
  if spec is None: done({'status':'failed','reason':'盘后包没取到','evidence':[]},3)
  crowd_env(spec,d or cfg.get('today') or '')
if ep=='tx_kline':
  if sym in (cfg.get('kline_fail') or []): done({'status':'failed','reason':'腾讯 K 线没取到 %s'%sym,'evidence':[]},3)
  rows=(cfg.get('klines') or {}).get(sym) or []
  if not rows: done({'status':'failed','reason':'腾讯 K 线返回 0 根','evidence':[]},3)
  ref='raw/extracted_tencent_tencent_kline_%s_%d.json'%(sym,os.getpid())
  json.dump({'rows':[{'date':r['date'],'open':1,'high':1,'low':1,'close':r['close'],'volume':1} for r in rows]},open(os.path.join(out,ref),'w'))
  done({'status':'ok','evidence':[{'field':'kline_points','value':len(rows),'raw_ref':ref}]})
if ep=='em_market_margin':
  rows=sorted(cfg.get('margin') or [],key=lambda r:r['date'])
  if not rows: done({'status':'failed','reason':'全市场两融汇总为空','evidence':[]},3)
  evs=[]
  for r in rows:
    k='margin|'+r['date']
    for src,fld,unit in (('rzrqye','market_margin_balance','元'),('rzjme','market_financing_net_buy','元'),('float_pct','market_financing_float_pct','%')):
      if r.get(src) is not None: evs.append({'field':fld,'value':r[src],'unit':unit,'period':r['date'],'record_key':k})
  last=rows[-1]; k='margin|latest'
  for src,fld,unit in (('rzye','market_financing_balance','元'),('rqye','market_short_balance','元'),('rzmre','market_financing_buy','元'),('float_pct','market_financing_float_pct','%')):
    if last.get(src) is not None: evs.append({'field':fld,'value':last[src],'unit':unit,'period':last['date'],'record_key':k})
  done({'status':'ok','evidence':evs})
if ep=='em_daily_dragon_tiger':
  day=args.get('trade_date') or ''
  if cfg.get('lhb_fail'): done({'status':'failed','reason':'东财龙虎榜接口没回','evidence':[]},3)
  stocks=cfg.get('lhb')
  if stocks is None:
    done({'status':'partial','degraded':'无龙虎榜数据(非交易日或盘后未更新)','evidence':[{'field':'dragon_tiger_market_count','value':0,'unit':'条','period':day}]},2)
  evs=[]
  for s in stocks:
    k='%s|%s'%(s['code'],(s.get('reason') or '')[:30])
    note='%s %s:%s'%(s['code'],s.get('name',''),(s.get('reason') or '')[:60])
    if s.get('net_buy') is not None: evs.append({'field':'dragon_tiger_market_net_buy','value':s['net_buy'],'unit':'万元','period':day,'record_key':k,'note':note})
    if s.get('change_pct') is not None: evs.append({'field':'dragon_tiger_market_change_pct','value':s['change_pct'],'unit':'%','period':day,'record_key':k,'note':note})
  evs.append({'field':'dragon_tiger_market_count','value':len(stocks),'unit':'条','period':day})
  evs.append({'field':'dragon_tiger_market_stocks','value':len({s['code'] for s in stocks}),'unit':'只','period':day})
  done({'status':'ok','evidence':evs})
if ep=='etf_shares':
  ex=args.get('exchange') or 'SH'; d=args.get('date') or ''
  key='etf_sz' if ex=='SZ' else ('etf_sh_prev' if d else 'etf_sh_now')
  spec=cfg.get(key)
  if spec is None: done({'status':'failed','reason':'交易所 ETF 份额没取到','evidence':[]},3)
  rows=spec.get('rows') or []; day=spec.get('date') or ''
  evs=[{'field':'etf_count','value':spec.get('count',len(rows)),'unit':'只','period':day}]
  for r in rows:
    evs.append({'field':'etf_shares','value':r['shares_10k'],'unit':'万份','period':day,'record_key':'%s:%s'%(ex,r['code']),'note':r.get('name') or r['code']})
  done({'status':'ok','evidence':evs})
done({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},3)
`;

type QuantCtx = ServiceContext & {
  setCfg(c: unknown): void; calls(): Call[];
  seed(endpoint: string, symbol: string, args: Record<string, unknown>, envelope: Record<string, unknown>): void;
};
function fakeCtx(tag: string): QuantCtx {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), `va-quant-${tag}-`));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE);
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot, { recursive: true });
  const log = path.join(repo, "calls.log");
  return {
    repoRoot: repo, dataRoot, python: PY, node: process.execPath,
    setCfg: (c) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c)),
    calls: () => { try { return fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call); } catch { return []; } },
    // 直接播种快照:cache_only 的历史累计按「上线日起逐日累计」验证,不必真跑 250 次取数
    seed: (endpoint, symbol, args, envelope) => {
      const key = snapshotKey(endpoint, symbol, args);
      const dir = path.join(dataRoot, "snapshots");
      fs.mkdirSync(dir, { recursive: true });
      const fetchedAt = new Date().toISOString();
      const snap = { schema: SNAPSHOT_SCHEMA, key, endpoint, symbol, fetched_at: fetchedAt,
        payload: { envelope, exit_code: 0, out_dir: "mcp/default", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: fetchedAt } };
      fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(snap, null, 2) + "\n");
    },
  };
}
const cleanup = (ctx: ServiceContext) => { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); };

// ── 夹具 ──
const klDates = (n: number, end: string): string[] => {
  const t = Date.parse(`${end}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(t - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
};
const KL_DATES = klDates(80, ANCHOR); // 80 个「交易日」(日历日即可,测试里 K 线给什么算什么),末位 = ANCHOR
const kl = (close: (i: number) => number) => KL_DATES.map((d, i) => ({ date: d, close: close(i) }));
const FLAT = kl(() => 100);
const OWN_CLOSE = kl((i) => (i === 0 ? 100 : i === KL_DATES.length - 1 ? 110 : 100));   // 末根比首根高 10%
const BENCH_CLOSE = kl((i) => (i === 0 ? 100 : i === KL_DATES.length - 1 ? 105 : 100));  // 基准末根高 5% → 超额 5 个百分点
const CROWD_VALS: Record<string, number> = {
  top1_share: 12.5, top5_share: 28.4, top10_share: 41.2, hhi: 0.0031, effective_n: 322.6,
  gini: 0.62, up_share: 46.8, amount_up_share: 52.1, leadership_spread: 3.4,
  pool_amount_share: 18.7, total_traded: 4823, total_amount: 1.23e12,
};
const POOL_RESULT = { pool: { available: true, reason: null, index_name: "国证2000", amount_share: 18.7 } };
const NO_POOL_VALS = Object.fromEntries(Object.entries(CROWD_VALS).filter(([k]) => k !== "pool_amount_share"));
const crowdSpec = (over: { vals?: Record<string, number>; result?: unknown; degraded?: string } = {}) => ({
  vals: over.vals ?? CROWD_VALS, // 整份替换(不合并):缺某个字段 = 信封真没暴露它
  result: over.result !== undefined ? over.result : POOL_RESULT,
  ...(over.degraded ? { degraded: over.degraded } : {}),
});
const crowdingCfg = (over: Record<string, unknown> = {}) => ({ today: ANCHOR, crowd_latest: crowdSpec(), klines: { sh000002: FLAT }, ...over });
const marginRows = (n: number, start: number, step: number) => klDates(n, ANCHOR).map((d, i) => ({ date: d, rzrqye: 1e10 + i, rzjme: start + i * step }));
// 龙虎榜:净买是万元(信封单位);前 6 只给逐条涨跌幅(信封 dragon_tiger_market_change_pct),后 6 只没给 → 视图照 null 不造
const LHB_STOCKS = Array.from({ length: 12 }, (_, i) => ({ code: `60${String(1000 + i)}`, name: `样本股${i}`, reason: "涨跌幅偏离值", net_buy: 12 - i, ...(i < 6 ? { change_pct: 10 - i } : {}) }));

function seedCrowdDay(ctx: QuantCtx, date: string, vals: Record<string, number | null>, poolShare: number | null = null): void {
  const evs = Object.entries(vals).filter(([, v]) => v !== null).map(([k, v]) => ({ field: k, value: v, unit: "", period: date }));
  if (poolShare !== null) evs.push({ field: "pool_amount_share", value: poolShare, unit: "%", period: date });
  ctx.seed("quant_market_crowding", "", { date }, { status: "ok", extra: { date }, evidence: evs });
}

// ── 登记 ──
test("登记:两个视图已登记;页面查询 quant / quant_flows 进汇总", () => {
  const vs = listViews();
  assert.ok(vs.some((v) => v.id === "quant_crowding" && v.label === "量化研究 · 拥挤与趋同"));
  assert.ok(vs.some((v) => v.id === "quant_flows" && v.label === "量化研究 · 资金与杠杆动向"));
  const q = FINANCE_PAGE_QUERIES.quant!;
  assert.equal(q.title, "量化研究 · 拥挤与趋同");
  assert.ok(q.intent.includes("集中度"), "intent 要回答「普涨还是窄幅抱团、处什么分位」");
  assert.deepEqual(q.blocks.map((b) => [b.id, b.endpoint]), [["crowding", "quant_market_crowding"]]);
  assert.deepEqual([...q.blocks[0]!.userArgs ?? []], ["date"], "只开放日期");
  const f = FINANCE_PAGE_QUERIES.quant_flows!;
  assert.equal(f.title, "量化研究 · 资金与杠杆动向");
  assert.equal(f.needsContext, true, "龙虎榜要营业日注入");
  assert.deepEqual(f.blocks.map((b) => [b.id, b.endpoint]), [
    ["margin", "em_market_margin"], ["lhb", "em_daily_dragon_tiger"], ["etf_sh", "etf_shares"], ["etf_sz", "etf_shares"],
  ]);
  assert.deepEqual(f.blocks[0]!.args, { days: 250 });
  assert.equal(f.blocks[1]!.injectContext, true);
  assert.deepEqual(f.blocks[1]!.injectAs, { date: "trade_date" }, "端点参数叫 trade_date,注入前改名");
  assert.deepEqual(f.blocks[2]!.args, { exchange: "SH" });
  assert.deepEqual(f.blocks[3]!.args, { exchange: "SZ" });
});

// ── 拥挤与趋同 ──
test("拥挤:坏 date / 坏 refresh → bad_query,什么都不取", async () => {
  const ctx = fakeCtx("crowd-badq");
  try {
    ctx.setCfg({});
    const bad: Record<string, string>[] = [{ date: "2026-13-40" }, { date: "20261009" }, { date: ANCHOR, refresh: "2" }, { date: "2026-10-11" }];
    for (const q of bad) {
      await assert.rejects(quantCrowding(ctx, q, sig(), NOW), (e: unknown) => e instanceof ServiceError && e.code === "bad_query", JSON.stringify(q));
    }
    assert.equal(ctx.calls().length, 0);
  } finally { cleanup(ctx); }
});

test("拥挤:九项结构读数的值与单位;没播种快照 → no_snapshot 全跳过、样本不足写明;K 线缺 → 超额行给原因不拖垮整页", async () => {
  const ctx = fakeCtx("crowd-readings");
  try {
    ctx.setCfg(crowdingCfg());
    const r = await quantCrowding(ctx, {}, sig(), NOW);
    assert.ok(r.available);
    assert.equal(r.date, ANCHOR, "锚点 = 端点给的 extra.date");
    assert.equal(r.reason, null);
    assert.deepEqual(r.readings.map((x) => x.key), ["top1_share", "top5_share", "top10_share", "hhi", "effective_n", "gini", "up_share", "amount_up_share", "leadership_spread"]);
    const by = Object.fromEntries(r.readings.map((x) => [x.key, x]));
    assert.equal(by.top1_share!.value, 12.5); assert.equal(by.top1_share!.unit, "%"); assert.equal(by.top1_share!.kind, "pct");
    assert.equal(by.top10_share!.value, 41.2);
    assert.equal(by.hhi!.kind, "score"); assert.equal(by.gini!.kind, "score");
    assert.equal(by.effective_n!.unit, "只"); assert.equal(by.effective_n!.kind, "count");
    assert.equal(by.leadership_spread!.unit, "个百分点");
    assert.ok(by.top10_share!.formula.includes("全市场成交额") && by.top10_share!.formula.includes("quant_market_crowding"), "formula 写分母、口径、来源");
    // 79 个历史日都没播种 → cache_only 全部 no_snapshot → 跳过,样本 0
    assert.equal(by.top10_share!.sample_days, 0);
    assert.equal(by.top10_share!.percentile, null);
    assert.equal(by.top10_share!.sample_note, "样本不足(N=0):分位从上线日按快照累计");
    assert.equal(r.note, "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);拥挤是风险状态描述,不等于价格一定反转;历史频率读数,不是买卖建议");
    assert.ok(r.note.includes("条件命中率方向读数"), "note 要点名方向读数,不藏数字");
    assert.ok(r.summary.includes("成交额前 10% 只数占 41.2%"));
    assert.ok(r.summary.includes("样本不足(N=0)"));
    assert.deepEqual(r.gaps, [...CROWDING_GAPS], "缺口 = 固定九条;no_snapshot 跳过不算失败缺口");
    assert.equal(CROWDING_GAPS.length, 9);
    // 风格池:result.pool.available true → share 照读
    assert.ok(r.style.pool.available);
    assert.equal(r.style.pool.share, 18.7);
    assert.equal(r.style.pool.index_name, "国证2000");
    assert.equal(r.style.benchmark, "sh000300");
    // 只给了 sh000002 的 K 线:两条风格行各自 available false + 原因,整页不塌
    assert.deepEqual(r.style.excess.map((x) => x.code), ["sz399303", "sh000852"]);
    assert.ok(r.style.excess.every((x) => !x.available && x.reason));
    assert.ok(r.timeliness.includes("盘后包") && r.source.includes("quant_market_crowding"));
  } finally { cleanup(ctx); }
});

test("拥挤:当日取不到 → available false + 原因写明,不拿 0 冒充", async () => {
  const ctx = fakeCtx("crowd-dayfail");
  try {
    ctx.setCfg({ today: ANCHOR, crowd_latest: null, klines: { sh000002: FLAT } });
    const r = await quantCrowding(ctx, {}, sig(), NOW);
    assert.equal(r.available, false);
    assert.ok(r.reason?.includes("盘后包没取到"));
    assert.ok(r.readings.every((x) => x.value === null && x.percentile === null));
    assert.equal(r.style.pool.available, false);
    assert.ok(r.style.pool.reason);
  } finally { cleanup(ctx); }
});

test("拥挤:250 日分位 = 小于等于它的比例(口径同 history.ts);样本不足 60 天写「样本不足(N=X)」", async () => {
  const ctx = fakeCtx("crowd-pct");
  try {
    const past = KL_DATES.slice(0, -1); // 79 个历史日
    ctx.setCfg(crowdingCfg({ crowd_latest: crowdSpec({ vals: { ...CROWD_VALS, top10_share: 30, pool_amount_share: 30 } }) }));
    // 只播种前 60 个历史日:top10_share = 1..60 → 当日 30 的分位 = 30/60 = 0.5;其余 19 天 no_snapshot 跳过
    past.slice(0, 60).forEach((d, i) => seedCrowdDay(ctx, d, { top10_share: i + 1 }, i + 1));
    const r = await quantCrowding(ctx, {}, sig(), NOW);
    const t10 = r.readings.find((x) => x.key === "top10_share")!;
    assert.equal(t10.sample_days, 60);
    assert.equal(t10.percentile, 0.5);
    assert.equal(t10.sample_note, null);
    assert.equal(r.style.pool.share_percentile, 0.5);
    assert.equal(r.style.pool.sample_days, 60);
    // 只播种 40 天:样本不足 → 分位 null + 说明
    const ctx2 = fakeCtx("crowd-pct40");
    try {
      ctx2.setCfg(crowdingCfg({ crowd_latest: crowdSpec({ vals: { ...CROWD_VALS, top10_share: 30 } }) }));
      past.slice(0, 40).forEach((d, i) => seedCrowdDay(ctx2, d, { top10_share: i + 1 }));
      const r2 = await quantCrowding(ctx2, {}, sig(), NOW);
      const t2 = r2.readings.find((x) => x.key === "top10_share")!;
      assert.equal(t2.sample_days, 40);
      assert.equal(t2.percentile, null);
      assert.equal(t2.sample_note, "样本不足(N=40):分位从上线日按快照累计");
    } finally { cleanup(ctx2); }
  } finally { cleanup(ctx); }
});

test("拥挤:风格池成分没取到 → available false + reason 照抄,集中度读数照出", async () => {
  const ctx = fakeCtx("crowd-poolfail");
  try {
    ctx.setCfg(crowdingCfg({
      crowd_latest: crowdSpec({
        vals: NO_POOL_VALS,
        result: { pool: { available: false, reason: "国证指数官网成分文件没取到", index_name: "国证2000" } },
        degraded: "风格池(国证2000)成分没取到:国证指数官网成分文件没取到",
      }),
    }));
    const r = await quantCrowding(ctx, {}, sig(), NOW);
    assert.ok(r.available, "池失败不致命");
    assert.equal(r.style.pool.available, false);
    assert.equal(r.style.pool.reason, "国证指数官网成分文件没取到", "reason 照抄端点给的");
    assert.equal(r.style.pool.share, null);
    assert.equal(r.style.pool.index_name, "国证2000");
    assert.equal(r.readings.find((x) => x.key === "top10_share")!.value, 41.2);
  } finally { cleanup(ctx); }
});

test("拥挤:风格超额 = (指数窗口收益 − 基准同窗口收益)×100 百分点;窗口 bar 不够 → 该窗口 null + window_note", async () => {
  const ctx = fakeCtx("crowd-excess");
  try {
    ctx.setCfg(crowdingCfg({ klines: { sh000002: FLAT, sh000300: BENCH_CLOSE, sz399303: OWN_CLOSE, sh000852: OWN_CLOSE } }));
    const r = await quantCrowding(ctx, {}, sig(), NOW);
    const row = r.style.excess.find((x) => x.code === "sh000852")!;
    assert.ok(row.available);
    assert.equal(row.excess.d20, 5, "110/100−1 对 105/100−1 = 5 个百分点");
    assert.equal(row.excess.d60, 5);
    assert.equal(row.excess.d120, null, "80 个对齐交易日不够 121 个");
    assert.ok(row.window_note?.includes("120"), "窗口不够要写明");
  } finally { cleanup(ctx); }
});

test("拥挤:某指数 K 线取不到 → 该行 available false + 原因,另一行照算,整页不塌", async () => {
  const ctx = fakeCtx("crowd-klinfail");
  try {
    ctx.setCfg(crowdingCfg({
      klines: { sh000002: FLAT, sh000300: BENCH_CLOSE, sh000852: OWN_CLOSE },
      kline_fail: ["sz399303"],
    }));
    const r = await quantCrowding(ctx, {}, sig(), NOW);
    const [g2000, z1000] = r.style.excess;
    assert.equal(g2000!.code, "sz399303");
    assert.equal(g2000!.available, false);
    assert.ok(g2000!.reason?.includes("腾讯 K 线没取到"));
    assert.equal(z1000!.available, true);
    assert.equal(z1000!.excess.d20, 5);
    assert.ok(r.available, "整页不塌");
  } finally { cleanup(ctx); }
});

test("拥挤:refresh=1 → 现取;不带 refresh 的第二次读当日快照", async () => {
  const ctx = fakeCtx("crowd-refresh");
  try {
    ctx.setCfg({ today: ANCHOR, crowd: { [ANCHOR]: crowdSpec() }, crowd_latest: crowdSpec(), klines: { sh000002: FLAT } });
    const r1 = await quantCrowding(ctx, { date: ANCHOR }, sig(), NOW);
    assert.equal(r1.readings.find((x) => x.key === "top10_share")!.value, 41.2);
    // 换一份 cfg:不带 refresh → 读到 r1 写的快照(prefer_cache);refresh=1 → 现取到新值
    ctx.setCfg({ today: ANCHOR, crowd: { [ANCHOR]: crowdSpec({ vals: { ...CROWD_VALS, top10_share: 55.5 } }) }, crowd_latest: crowdSpec(), klines: { sh000002: FLAT } });
    ctx.calls(); // 触发读一次(不存在的日志 → [])
    const r2 = await quantCrowding(ctx, { date: ANCHOR }, sig(), NOW);
    assert.equal(r2.readings.find((x) => x.key === "top10_share")!.value, 41.2, "prefer_cache 读 r1 的快照");
    const r3 = await quantCrowding(ctx, { date: ANCHOR, refresh: "1" }, sig(), NOW);
    assert.equal(r3.readings.find((x) => x.key === "top10_share")!.value, 55.5, "refresh=1 现取");
    const dayCalls = ctx.calls().filter((c) => c.ep === "quant_market_crowding");
    assert.equal(dayCalls.length, 2, "真取数只发生两次:r1 与 refresh;r2 读快照不取数");
    assert.ok(dayCalls.every((c) => c.args.date === ANCHOR));
  } finally { cleanup(ctx); }
});

// ── 资金与杠杆动向 ──
const flowsCfg = (over: Record<string, unknown> = {}) => ({
  // 融资净买入按元给(信封单位):2e8 起、每行 +1e8 → 末 5 行 22~26 亿、末 20 行 7~26 亿,手算见断言
  margin: marginRows(25, 2e8, 1e8).map((r, i) => ({ ...r, ...(i === 24 ? { rzye: 9e9, rqye: 1e8, rzmre: 5e8, float_pct: 2.35 } : {}) })),
  lhb: LHB_STOCKS,
  etf_sh_now: { date: ANCHOR, count: 5, rows: [
    { code: "510300", name: "沪深300ETF", shares_10k: 120 },
    { code: "512880", name: "证券ETF", shares_10k: 180 },
    { code: "588000", name: "科创50ETF", shares_10k: 30 },
    { code: "510500", name: "中证500ETF", shares_10k: 50 },
    { code: "588080", name: "科创板50ETF", shares_10k: 80 },
  ] },
  etf_sh_prev: { date: "2026-10-08", rows: [
    { code: "510300", name: "沪深300ETF", shares_10k: 100 },
    { code: "512880", name: "证券ETF", shares_10k: 200 },
    { code: "588000", name: "科创50ETF", shares_10k: 10 },
    { code: "510500", name: "中证500ETF", shares_10k: 0 },
  ] },
  etf_sz: { date: "2026-10-10", count: 123 },
  klines: { sh000002: FLAT },
  ...over,
});

test("资金:两融 5 / 20 日累计手算;占比分位样本不足写说明;数据日写明", async () => {
  const ctx = fakeCtx("flows-margin");
  try {
    ctx.setCfg(flowsCfg());
    const r = await quantFlows(ctx, {}, sig(), NOW);
    assert.equal(r.date, "2026-10-10", "营业日 = 视图当天");
    assert.ok(r.margin.available);
    assert.equal(r.margin.data_date, ANCHOR);
    assert.equal(r.margin.series_days, 25);
    // 元口径手算:末 5 行 22~26 亿 = 120 亿;末 20 行 7~26 亿 = 330 亿
    assert.equal(r.margin.rzjme_5d, 120e8);
    assert.equal(r.margin.rzjme_20d, 330e8);
    assert.deepEqual([r.margin.latest!.rzrqye, r.margin.latest!.rzye, r.margin.latest!.rqye, r.margin.latest!.rzjme, r.margin.latest!.rzye_float_pct],
      [1e10 + 24, 9e9, 1e8, 26e8, 2.35]);
    // 逐日占比序列:信封只暴露最新一行 → 分位 null + 说明,不造
    assert.equal(r.margin.float_pct_percentile, null);
    assert.equal(r.margin.float_pct_sample_days, 0);
    assert.ok(r.margin.float_pct_sample_note?.startsWith("样本不足(N=0)"));
    assert.ok(r.timeliness.includes("T+1"));
  } finally { cleanup(ctx); }
});

test("资金:两融不足 20 行 → 20 日累计给 null,不拿几行的和冒充", async () => {
  const ctx = fakeCtx("flows-margin6");
  try {
    ctx.setCfg(flowsCfg({ margin: marginRows(6, 100, 100) }));
    const r = await quantFlows(ctx, {}, sig(), NOW);
    assert.ok(r.margin.available);
    assert.equal(r.margin.series_days, 6);
    assert.equal(r.margin.rzjme_5d, 200 + 300 + 400 + 500 + 600);
    assert.equal(r.margin.rzjme_20d, null);
  } finally { cleanup(ctx); }
});

test("资金:ETF 按代码 join;质量门(前一日 ≤ 0 或 |变化| > 150%)进 excluded;coverage = join 上数 / 沪市总数;深市快照写说明", async () => {
  const ctx = fakeCtx("flows-etf");
  try {
    ctx.setCfg(flowsCfg());
    const r = await quantFlows(ctx, {}, sig(), NOW);
    assert.ok(r.etf.available);
    assert.equal(r.etf.date, ANCHOR);
    assert.equal(r.etf.prev_date, "2026-10-08");
    assert.deepEqual(r.etf.rows.map((x) => [x.code, x.change_pct]), [["510300", 20], ["512880", -10]], "按 |变化| 降序");
    assert.equal(r.etf.rows[0]!.shares_10k, 120);
    assert.equal(r.etf.rows[0]!.prev_shares_10k, 100);
    assert.deepEqual(r.etf.excluded.map((x) => x.code).sort(), ["510500", "588000"]);
    assert.ok(r.etf.excluded.every((x) => x.reason === "份额异常,疑似拆分或数据问题"));
    assert.equal(r.etf.coverage, 0.8, "join 上 4 只 / 沪市 5 只");
    assert.equal(r.etf.sz.available, true);
    assert.equal(r.etf.sz.count, 123);
    assert.equal(r.etf.sz.note, "深市只有快照,变化率从上线日累计");
  } finally { cleanup(ctx); }
});

test("资金:龙虎榜按净买排前 10;净买万元换算成元;逐条涨跌幅读信封、没给 null 不造;机构席位净额写明不造;非交易日 available false + 原因不抛", async () => {
  const ctx = fakeCtx("flows-lhb");
  try {
    ctx.setCfg(flowsCfg());
    const r = await quantFlows(ctx, {}, sig(), NOW);
    assert.ok(r.lhb.available);
    assert.equal(r.lhb.count, 12);
    assert.equal(r.lhb.date, "2026-10-10");
    assert.equal(r.lhb.top.length, 10);
    assert.equal(r.lhb.top[0]!.net_buy, 120000, "信封 12 万元 → 视图元 ×1e4");
    assert.deepEqual([r.lhb.top[0]!.code, r.lhb.top[0]!.name, r.lhb.top[0]!.reason], [`60${1000}`, "样本股0", "涨跌幅偏离值"]);
    assert.equal(r.lhb.top[0]!.change_pct, 10, "逐条涨跌幅照读信封 dragon_tiger_market_change_pct");
    assert.equal(r.lhb.top[6]!.change_pct, null, "信封没给的那只 → null,不造");
    assert.equal(r.lhb.inst_note, "机构席位净额未暴露,个股明细看 em_dragon_tiger");

    // 同一 ctx 换 cfg 再跑必须 refresh=1:不带 refresh 时 prefer_cache 会读到 r1 写的快照,改 cfg 不生效
    ctx.setCfg(flowsCfg({ lhb: null }));
    const r2 = await quantFlows(ctx, { refresh: "1" }, sig(), NOW);
    assert.equal(r2.lhb.available, false, "非交易日 / 盘后未更新:诚实给原因,不抛");
    assert.ok(r2.lhb.reason?.includes("无龙虎榜数据"));
    assert.equal(r2.lhb.top.length, 0);

    ctx.setCfg(flowsCfg({ lhb_fail: true }));
    const r3 = await quantFlows(ctx, { refresh: "1" }, sig(), NOW);
    assert.equal(r3.lhb.available, false);
    assert.ok(r3.lhb.reason?.includes("东财龙虎榜接口没回"));
  } finally { cleanup(ctx); }
});

test("资金:三块都取不到 → available false + 逐块原因;缺口 = 固定六条;refresh 参数校验", async () => {
  const ctx = fakeCtx("flows-dead");
  try {
    ctx.setCfg({ margin: [], lhb: null, etf_sh_now: null, etf_sz: null, klines: {} });
    const r = await quantFlows(ctx, {}, sig(), NOW);
    assert.equal(r.available, false);
    assert.ok(r.reason?.includes("全市场两融汇总为空") && r.reason?.includes("无龙虎榜数据") && r.reason?.includes("沪市 ETF 份额没取到"));
    assert.equal(r.margin.available, false);
    assert.equal(r.etf.sz.available, false);
    assert.deepEqual(r.gaps, [...FLOWS_GAPS]);
    assert.equal(FLOWS_GAPS.length, 6);
    await assert.rejects(quantFlows(ctx, { refresh: "2" }, sig(), NOW), (e: unknown) => e instanceof ServiceError && e.code === "bad_query");
  } finally { cleanup(ctx); }
});

test("资金:三块齐 → summary 一段话逐块报数", async () => {
  const ctx = fakeCtx("flows-ok");
  try {
    ctx.setCfg(flowsCfg());
    const r = await quantFlows(ctx, {}, sig(), NOW);
    assert.ok(r.available);
    assert.equal(r.reason, null);
    assert.ok(r.summary.includes("融资余额 90 亿元"));
    assert.ok(r.summary.includes("5 日融资净买入 120 亿元"), "summary 的净买入按元换算成亿,和手算一致");
    assert.ok(r.summary.includes("龙虎榜 12 家上榜"));
    assert.ok(r.summary.includes("沪市 ETF 份额变化最大 510300"));
    assert.ok(r.note.includes("T+1"));
    assert.ok(r.note.includes("条件命中率方向读数"), "note 要点名方向读数,不藏数字");
    assert.ok(r.source.includes("etf_shares"));
  } finally { cleanup(ctx); }
});
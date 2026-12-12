// 指数贡献点与失真:纯函数口径(贡献点、等权、失真读数)+ 整条链路(假取数器)。
// 纪律:贡献点是近似分解(月度权重 × 实时行情),口径写明;缺的写缺口不填 0;榜是分解不是推荐。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { UNIVERSES } from "../src/finance/candidates.ts";
import { CONTRIB_INDEXES, contributions, indexContrib } from "../src/finance/index_contrib.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const NOW = new Date("2026-10-10T08:00:00Z");
const sig = () => new AbortController().signal;
type Call = { ep: string; args: Record<string, unknown>; symbol?: string };

// ── 假取数器:权重文件落 raw 全表 + 证据前 30;腾讯批量行情按 cfg 给指数 / 成分两本账 ──
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args,'symbol':(a[a.index('--symbol')+1] if '--symbol' in a else '')})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env,code=0): print(json.dumps(env,ensure_ascii=False)); sys.exit(code)
def fin(evs,extra=None): done({'status':'ok','extra':extra or {},'evidence':evs})
if ep=='index_weights':
  w=cfg.get('weights')
  if w is None: done({'status':'failed','reason':cfg.get('weights_err') or '权重文件为空','evidence':[]},3)
  rows=w['rows']
  if cfg.get('no_raw'):
    ref='raw/gone.json'
  else:
    json.dump({'rows':rows},open(os.path.join(out,'raw','weights.json'),'w',encoding='utf-8'))
    ref='raw/weights.json'
  evs=[{'field':'index_member_count','value':len(rows),'period':w.get('date') or '','raw_ref':ref}]
  for r in sorted(rows,key=lambda r:-(r.get('weight_percent') or 0))[:30]:
    evs.append({'field':'index_weight','value':r.get('weight_percent'),'record_key':'000300:%s'%r['code'],'note':'%s;SH'%(r.get('name') or ''),'period':w.get('date') or ''})
  fin(evs,{'index_code':'000300','date':w.get('date')})
if ep=='tx_quotes_batch':
  q=cfg.get('quotes')
  if q is None: done({'status':'failed','reason':cfg.get('quotes_err') or '腾讯无返回','evidence':[]},3)
  idx=q.get('index') or {}; st=q.get('stocks') or {}; stale=set(q.get('stale') or [])
  evs=[]; codes=[]
  for c in args.get('codes') or []:
    codes.append(c)
    rec=idx.get(c) or st.get(c)
    if rec is None: continue
    if rec.get('change_pct') is not None: evs.append({'field':'change_pct','value':rec['change_pct'],'record_key':c,'note':'%s(%s)'%(rec.get('name') or c,c)})
    if rec.get('price') is not None: evs.append({'field':'price','value':rec['price'],'record_key':c})
    if rec.get('quote_time'): evs.append({'field':'quote_time','value':rec['quote_time'],'record_key':c})
    if rec.get('name'): evs.append({'field':'security_name','value':rec['name'],'record_key':c})
  fin(evs,{'codes':codes,'stale':[c for c in codes if c in stale]})
done({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},3)
`;

function fakeCtx(): ServiceContext & { setCfg(c: unknown): void; calls(): Call[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-indexcontrib-"));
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
  };
}
const cleanup = (ctx: ServiceContext) => { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); };

// ── 夹具:5 只成分(权重 40/25/20/10/5),丁停牌无报价,戊没在名单里核对前先都在 ──
const WEIGHTS = {
  date: "2026-11-28",
  rows: [
    { index_code: "000300", code: "600001", name: "甲", weight_percent: 40 },
    { index_code: "000300", code: "600002", name: "乙", weight_percent: 25 },
    { index_code: "000300", code: "600003", name: "丙", weight_percent: 20 },
    { index_code: "000300", code: "600004", name: "丁", weight_percent: 10 },
    { index_code: "000300", code: "600005", name: "戊", weight_percent: 5 },
  ],
};
const QUOTES = {
  index: { sh000300: { change_pct: 1.5, price: 4215.3, quote_time: "15:00:03", name: "沪深300" } },
  stocks: {
    "600001": { change_pct: 2.0, name: "甲" },
    "600002": { change_pct: -1.0, name: "乙" },
    "600003": { change_pct: 0.5, name: "丙" },
    "600004": { change_pct: null, name: "丁" },
    "600005": { change_pct: 3.0, name: "戊" },
  },
  stale: ["600004"],
};

test("指数贡献:视图已登记;指数不支持或参数不对什么都不取;date 不参与(当下口径)", async () => {
  assert.ok(listViews().some((v) => v.id === "index_contrib" && v.label === "指数贡献与失真"));
  assert.ok(CONTRIB_INDEXES.some((u) => u.id === "hs300" && u.quote_code === "sh000300"));
  assert.ok(!CONTRIB_INDEXES.some((u) => u.id === "zz2000"), "中证2000 没有核验过的腾讯代码,不进支持列表");
  const ctx = fakeCtx();
  try {
    const bad: Record<string, string>[] = [{ index: "zz2000" }, { index: "nope" }, { index: "hs300", refresh: "2" }];
    for (const q of bad) {
      await assert.rejects(indexContrib(ctx, q, sig(), NOW), (e: unknown) => e instanceof ServiceError && e.code === "bad_query");
    }
    assert.equal(ctx.calls().length, 0);
  } finally { cleanup(ctx); }
});

test("贡献分解:纯函数 —— 贡献点 = 权重% × 涨跌幅 ÷ 100;等权、中位、前五占比、停牌与缺行情各自记", () => {
  const w = [
    { symbol: "600001", name: "甲", weight_pct: 50 },
    { symbol: "600002", name: "乙", weight_pct: 30 },
    { symbol: "600003", name: "丙", weight_pct: 20 },
  ];
  const quotes = new Map([
    ["600001", { name: "甲", change_pct: 2, halted: false }],
    ["600002", { name: "乙", change_pct: -1, halted: false }],
  ]);
  const st = contributions(w, quotes);
  assert.equal(st.counted, 2);
  assert.equal(st.missing_quotes, 1, "丙没取到行情");
  assert.equal(st.halted, 0);
  assert.deepEqual([st.up, st.down, st.flat], [1, 1, 0]);
  assert.equal(st.equal_avg, 0.5);
  assert.equal(st.equal_median, 0.5);
  assert.equal(st.sum_contrib_pp, 0.7, "50%×2% − 30%×1%");
  assert.equal(st.counted_weight, 80);
  assert.equal(st.weight_sum, 100);
  assert.equal(st.top5_share, 1);
  assert.equal(st.top[0]!.symbol, "600001");
  assert.equal(st.top[0]!.contrib_pp, 1);
  assert.equal(st.bottom[0]!.symbol, "600002");
  assert.equal(st.bottom[0]!.contrib_pp, -0.3);
  // 停牌:有行情行但没涨跌幅 → 贡献是缺,不算进等权
  const st2 = contributions(w, new Map([["600001", { name: "甲", change_pct: null, halted: true }]]));
  assert.equal(st2.counted, 0);
  assert.equal(st2.halted, 1);
  assert.equal(st2.missing_quotes, 2);
  assert.equal(st2.equal_avg, null);
  assert.deepEqual(st2.top, []);
  // 中位数:偶数个取中间两个的平均
  const st3 = contributions(
    [{ symbol: "a", name: "A", weight_pct: 25 }, { symbol: "b", name: "B", weight_pct: 25 }, { symbol: "c", name: "C", weight_pct: 25 }, { symbol: "d", name: "D", weight_pct: 25 }],
    new Map([["a", { name: "A", change_pct: 1, halted: false }], ["b", { name: "B", change_pct: 2, halted: false }], ["c", { name: "C", change_pct: 3, halted: false }], ["d", { name: "D", change_pct: 4, halted: false }]]),
  );
  assert.equal(st3.equal_median, 2.5);
  // 空名单:全空不炸
  const st4 = contributions([], new Map());
  assert.equal(st4.counted, 0);
  assert.equal(st4.up, null);
  assert.equal(st4.weight_sum, 0);
  assert.equal(st4.top5_share, null);
});

test("指数贡献:整条链路 —— 权重全表 + 指数行情 + 成分行情拼出贡献榜与失真读数", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ weights: WEIGHTS, quotes: QUOTES });
    const r = await indexContrib(ctx, { index: "hs300" }, sig(), NOW);
    assert.ok(r.available);
    assert.equal(r.reason, null);
    assert.deepEqual([r.index.id, r.index.label, r.index.code, r.index.provider, r.index.quote_code], ["hs300", "沪深300", "000300", "csi", "sh000300"]);
    // 权重:全表读到,as_of 是文件日期
    assert.ok(r.weight_full);
    assert.equal(r.weight_as_of, "2026-11-28");
    assert.equal(r.weight_count, 5);
    assert.equal(r.weight_sum, 100);
    // 指数行情
    assert.equal(r.index_change_pct, 1.5);
    assert.equal(r.index_price, 4215.3);
    assert.equal(r.quote_time, "15:00:03");
    // 成分:丁停牌没报价 → 缺,不当 0
    assert.equal(r.counted, 4);
    assert.equal(r.missing_quotes, 0);
    assert.equal(r.halted, 1);
    assert.deepEqual([r.up, r.down, r.flat], [3, 1, 0]);
    assert.equal(r.equal_avg, 1.125);
    assert.equal(r.equal_median, 1.25);
    assert.equal(r.sum_contrib_pp, 0.8, "40%×2% + 25%×(−1%) + 20%×0.5% + 5%×3%");
    assert.equal(r.counted_weight, 90, "算出贡献的四只的权重合计");
    assert.equal(r.top5_share, 1);
    assert.equal(r.top[0]!.symbol, "600001");
    assert.equal(r.top[0]!.contrib_pp, 0.8);
    assert.equal(r.bottom[0]!.symbol, "600002");
    assert.equal(r.bottom[0]!.contrib_pp, -0.25);
    // 失真:指数 +1.50% vs 等权 +1.13% → 差 0.38 个百分点,权重股拉着走
    assert.ok(r.distortion);
    assert.equal(r.distortion!.gap_pp, 0.38);
    assert.ok(r.distortion!.reading.includes("指数比等权高 0.38 个百分点"));
    assert.ok(r.distortion!.reading.includes("涨幅集中在权重股"));
    assert.ok(r.distortion!.reading.includes("前五大贡献合计 +0.80 个百分点"));
    assert.ok(r.distortion!.reading.includes("上涨 3 · 下跌 1 · 平盘 0"));
    // 缺口与时效
    assert.deepEqual(r.gaps, []);
    assert.ok(r.timeliness.includes("不随复盘日期变"));
    assert.ok(r.note.includes("近似分解"));
    assert.ok(r.summary.includes("沪深300 +1.50%"));
    assert.ok(r.summary.includes("最大贡献 甲 +0.80 个百分点"));
    // 调用:权重 1 次 + 指数行情 1 次 + 成分 1 批(5 只 ≤ 50)
    assert.deepEqual(ctx.calls().map((c) => c.ep).sort(), ["index_weights", "tx_quotes_batch", "tx_quotes_batch"]);
    assert.equal(ctx.calls().find((c) => c.ep === "index_weights")!.args["provider"], "csi");
  } finally { cleanup(ctx); }
});

test("指数贡献:权重全表读不到时退回证据前 30 并写缺口;换指数用各自的腾讯代码", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ weights: WEIGHTS, quotes: QUOTES, no_raw: true });
    const r = await indexContrib(ctx, { index: "hs300", refresh: "1" }, sig(), NOW);
    assert.ok(r.available);
    assert.ok(!r.weight_full);
    assert.ok(r.gaps.some((g) => g.includes("权重全表没读到") && g.includes("前 5 只")));
    assert.equal(r.counted, 4, "证据里也是这 5 只,贡献照算");
    assert.equal(r.top[0]!.contrib_pp, 0.8);

    // 中证500:权重文件按 000905 取,行情按 sh000905
    ctx.setCfg({ weights: { date: "2026-11-28", rows: WEIGHTS.rows.slice(0, 2) }, quotes: { index: { sh000905: { change_pct: 0.8, name: "中证500" } }, stocks: { "600001": { change_pct: 2.0, name: "甲" }, "600002": { change_pct: 1.0, name: "乙" } } } });
    const r2 = await indexContrib(ctx, { index: "zz500" }, sig(), NOW);
    assert.equal(r2.index.quote_code, "sh000905");
    assert.equal(r2.index_change_pct, 0.8);
    assert.equal(r2.counted, 2);
    const idxCall = ctx.calls().filter((c) => c.ep === "tx_quotes_batch").find((c) => ((c.args["codes"] as string[]) ?? []).includes("sh000905"));
    assert.deepEqual(idxCall!.args["codes"], ["sh000905"], "指数行情按 zz500 自己的腾讯代码取");
  } finally { cleanup(ctx); }
});

test("指数贡献:源失败写缺口不填 0 —— 权重没取到整榜不算;行情没取到失真不算;成分没返回逐只点名", async () => {
  const ctx = fakeCtx();
  try {
    // 权重文件失败:成分名单都没有 → available=false,原因写清
    ctx.setCfg({ weights: null, quotes: QUOTES, weights_err: "中证官网超时" });
    const r = await indexContrib(ctx, { index: "hs300" }, sig(), NOW);
    assert.equal(r.available, false);
    assert.ok(r.reason?.includes("贡献点一只都没算出来"));
    assert.ok(r.gaps.some((g) => g.includes("权重文件没取到") && g.includes("中证官网超时")));
    assert.equal(r.index_change_pct, 1.5, "指数行情是另一条源,照常给");
    assert.equal(r.distortion, null, "没有成分等权,失真不算");
    assert.equal(ctx.calls().filter((c) => c.ep === "tx_quotes_batch").length, 1, "只取了指数,没有成分批");

    // 行情全失败:指数与成分都写缺口,失真不算
    ctx.setCfg({ weights: WEIGHTS, quotes: null, quotes_err: "腾讯超时" });
    const r2 = await indexContrib(ctx, { index: "hs300", refresh: "1" }, sig(), NOW);
    assert.equal(r2.available, false);
    assert.ok(r2.gaps.some((g) => g.includes("指数行情没取到") && g.includes("腾讯超时")));
    assert.ok(r2.gaps.some((g) => g.includes("腾讯行情没取到 5 只成分") && g.includes("腾讯超时")));
    assert.equal(r2.distortion, null);
    assert.equal(r2.equal_avg, null);

    // 成分只返回 1 只:没返回的逐只点名写缺口,等权只按有行情的算
    ctx.setCfg({ weights: WEIGHTS, quotes: { index: QUOTES.index, stocks: { "600001": { change_pct: 2.0, name: "甲" } } } });
    const r3 = await indexContrib(ctx, { index: "hs300", refresh: "1" }, sig(), NOW);
    assert.ok(r3.available);
    assert.equal(r3.counted, 1);
    assert.ok(r3.gaps.some((g) => g.includes("腾讯行情没有返回 4 只") && g.includes("600002、600003、600004、600005")));
    assert.equal(r3.equal_avg, 2.0);
    assert.equal(r3.distortion!.gap_pp, -0.5, "指数 +1.50% vs 等权 +2.00%");
    assert.ok(r3.distortion!.reading.includes("权重股拖住了指数"));
  } finally { cleanup(ctx); }
});

test("指数贡献:10 个可选指数(三个分板块的只进贡献、不进候选池);bad_query 提示列全;响应带 indexes 列表", async () => {
  assert.equal(CONTRIB_INDEXES.length, 10, "原 7 个 + 上证综指 / 深证成指 / 北证50");
  for (const [id, label, code, provider, quote] of [
    ["shcomp", "上证综指", "000001", "csi", "sh000001"],
    ["szcomp", "深证成指", "399001", "cni", "sz399001"],
    ["bj50", "北证50", "899050", "csi", "bj899050"],
  ] as const) {
    const u = CONTRIB_INDEXES.find((x) => x.id === id);
    assert.ok(u, `${id} 在支持列表里`);
    assert.deepEqual([u!.label, u!.code, u!.provider, u!.quote_code], [label, code, provider, quote]);
  }
  assert.ok(!UNIVERSES.some((u) => ["shcomp", "szcomp", "bj50"].includes(u.id)), "三个分板块指数不进候选池(候选池本波不动)");

  const ctx = fakeCtx();
  try {
    // bad_query 提示把 10 个都列出来(前端选择器 / 用户改查询时照着认)
    await assert.rejects(indexContrib(ctx, { index: "nope" }, sig(), NOW), (e: unknown) => {
      const msg = e instanceof Error ? e.message : "";
      return e instanceof ServiceError && e.code === "bad_query" &&
        ["沪深300(hs300)", "中证A500(a500)", "中证500(zz500)", "中证1000(zz1000)", "上证50(sz50)", "科创50(kc50)", "创业板指(cyb)",
          "上证综指(shcomp)", "深证成指(szcomp)", "北证50(bj50)"].every((s) => msg.includes(s));
    });
    // 响应带 indexes 列表(选择器由它驱动,页面不自编一份)
    ctx.setCfg({ weights: WEIGHTS, quotes: QUOTES });
    const r = await indexContrib(ctx, { index: "hs300" }, sig(), NOW);
    assert.equal(r.indexes.length, 10);
    assert.deepEqual(r.indexes[0], { id: "hs300", label: "沪深300" });
    assert.ok(r.indexes.some((u) => u.id === "shcomp" && u.label === "上证综指"));
    assert.ok(r.indexes.some((u) => u.id === "szcomp" && u.label === "深证成指"));
    assert.ok(r.indexes.some((u) => u.id === "bj50" && u.label === "北证50"));
    // 口径里写明:权重文件按指数来;大指数一次刷新要跑几十批行情
    assert.ok(r.note.includes("页面会显示进行中"));
    assert.ok(r.timeliness.includes("页面会显示进行中"));
  } finally { cleanup(ctx); }
});

test("指数贡献:上证综指 —— 权重按 000001(csi)取,指数行情按 sh000001(腾讯裸码 000001 会路由成平安银行)", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({
      weights: WEIGHTS,
      quotes: {
        index: { sh000001: { change_pct: 0.49, price: 3652.71, quote_time: "15:00:03", name: "上证指数" } },
        stocks: { "600001": { change_pct: 2.0, name: "甲" }, "600002": { change_pct: -1.0, name: "乙" } },
      },
    });
    const r = await indexContrib(ctx, { index: "shcomp" }, sig(), NOW);
    assert.ok(r.available);
    assert.deepEqual([r.index.id, r.index.label, r.index.code, r.index.provider, r.index.quote_code], ["shcomp", "上证综指", "000001", "csi", "sh000001"]);
    assert.equal(r.index_change_pct, 0.49, "指数行情按 sh000001 读到,不是裸码 000001(平安银行)");
    const w = ctx.calls().find((c) => c.ep === "index_weights")!;
    assert.deepEqual([w.symbol, w.args["provider"]], ["000001", "csi"]);
    const idxCall = ctx.calls().find((c) => c.ep === "tx_quotes_batch" && ((c.args["codes"] as string[]) ?? []).includes("sh000001"));
    assert.ok(idxCall, "指数行情按 sh000001 取");
    assert.ok(!ctx.calls().some((c) => c.ep === "tx_quotes_batch" && ((c.args["codes"] as string[]) ?? []).includes("000001")), "不用裸码 000001 取行情");
    assert.ok(r.summary.includes("上证综指 +0.49%"));
  } finally { cleanup(ctx); }
});
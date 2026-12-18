// 板块热度:纯函数口径(名次分、权重归一)+ 整条链路(假取数器)。
// 纪律:缺的维度标「缺」不填 0;历史日期不取实时榜并写缺口;源失败逐条写缺口;全失败时 available=false 说明原因。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { boardNameOf, heatFrom, rankScores, sectorHeat } from "../src/finance/shortline/sector_heat.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const NOW = new Date("2026-10-10T08:00:00Z"); // 北京时间当天 16:00 → today = 2026-10-10
const sig = () => new AbortController().signal;
type Call = { ep: string; args: Record<string, unknown> };

// ── 假取数器:四个端点各按 cfg.json 给证据(协议同 fetch_endpoint.py:--endpoint --args --out-dir,stdout 一个信封) ──
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env,code=0): print(json.dumps(env,ensure_ascii=False)); sys.exit(code)
def fin(evs,extra=None): done({'status':'ok','extra':extra or {'settled':True},'evidence':evs})
if ep=='cn_shortline_facts':
  f=cfg.get('facts')
  if f is None: done({'status':'failed','reason':cfg.get('facts_err') or '东财涨停池为空','evidence':[]},3)
  evs=[]
  if f.get('count') is not None: evs.append({'field':'theme_count','value':f['count']})
  if f.get('concentration') is not None: evs.append({'field':'theme_concentration','value':f['concentration']})
  for t in f.get('themes') or []:
    k=t['sector']
    for src,name in (('limit_up','theme_limit_up'),('highest','theme_highest'),('broken','theme_broken'),('broken_rate','theme_broken_rate')):
      if t.get(src) is not None: evs.append({'field':name,'value':t[src],'record_key':k})
    if t.get('first_seal'): evs.append({'field':'theme_first_seal','value':t['first_seal'],'record_key':k})
  fin(evs)
if ep=='cn_shortline_theme_rotation':
  r=cfg.get('rotation')
  if r is None: done({'status':'failed','reason':'涨停原因源没配','evidence':[]},3)
  # 真实信封形状:mappers_shortline 把 build_theme_rotation 的返回值整个放进 extra.result,
  # 即 result = {date, days, settled, rotation: {available, dates, themes, reason?}};
  # rotation_bare 模拟旧夹具的平铺形状(result 直接是 {dates, themes}),用来钉住「结构缺失」的读法。
  if cfg.get('rotation_bare'): fin([],{'settled':True,'result':r})
  else: fin([],{'settled':True,'result':{'date':'2026-10-10','days':5,'settled':True,'rotation':r}})
if ep=='em_industry_comparison':
  c=cfg.get('comp')
  if c is None: done({'status':'failed','reason':'东财行业榜为空','evidence':[]},3)
  evs=[]
  for b in c:
    rk=str(b['code']); note='%s 排名 %s 领涨 %s'%(b['name'],b.get('rank','?'),b.get('leader','—'))
    for src,fld in (('change_pct','industry_board_change_pct'),('up_count','industry_board_up_count'),('down_count','industry_board_down_count')):
      if b.get(src) is not None: evs.append({'field':fld,'value':b[src],'record_key':rk,'note':note})
  evs.append({'field':'industry_board_total','value':len(c)})
  fin(evs,{'top':c[:10]})
if ep=='em_board_fund_flow':
  f=cfg.get('fund')
  if f is None: done({'status':'failed','reason':cfg.get('fund_err') or '资金流榜为空','evidence':[]},3)
  evs=[]
  for b in f:
    rk='industry|'+str(b['code']); note='%s 排名 %s'%(b['name'],b.get('rank','?'))
    for src,fld in (('main_net','board_main_net_today'),('main_pct','board_main_pct_today')):
      if b.get(src) is not None: evs.append({'field':fld,'value':b[src],'record_key':rk,'note':note})
  st='ok'; miss=[]
  if cfg.get('fund_partial'):
    st='partial'; miss=[{'field':'board_main_net_today','reason':cfg['fund_partial']}]
  done({'status':st,'extra':{'board_type':'industry','period':'today','total':len(f)},'evidence':evs,'missing':miss},2 if st=='partial' else 0)
if ep=='em_board_fund_flow_bkzj':
  b=cfg.get('fund_bkzj')
  if b is None: done({'status':'failed','reason':cfg.get('bkzj_err') or 'getbkzj 备源不可用','evidence':[]},3)
  evs=[]
  for x in b:
    rk='industry|'+str(x['code']); note='%s 排名 %s'%(x['name'],x.get('rank','?'))
    # getbkzj 同 mapper:给 board_main_net_today;不给净占比 → main_pct 缺(留空,不填 0)
    if x.get('main_net') is not None: evs.append({'field':'board_main_net_today','value':x['main_net'],'record_key':rk,'note':note})
    if x.get('main_pct') is not None: evs.append({'field':'board_main_pct_today','value':x['main_pct'],'record_key':rk,'note':note})
  fin(evs,{'source':'bkzj'})
done({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},3)
`;

function fakeCtx(): ServiceContext & { setCfg(c: unknown): void; calls(): Call[]; clearCalls(): void } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-sectorheat-"));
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
    clearCalls: () => fs.rmSync(log, { force: true }),
  };
}
const cleanup = (ctx: ServiceContext) => { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); };

// ── 夹具 ──
const FACTS = {
  count: 3, concentration: 0.58,
  themes: [
    { sector: "半导体", limit_up: 7, highest: 4, broken: 2, broken_rate: 0.22, first_seal: "093512" },
    { sector: "证券", limit_up: 3, highest: 3, broken: 1, broken_rate: 0.25, first_seal: "100203" },
    { sector: "光伏设备", limit_up: 2, highest: 2, broken: 0, broken_rate: 0.0, first_seal: "111500" },
  ],
};
const COMP = [
  { code: "BK1036", name: "半导体", change_pct: 3.2, up_count: 180, down_count: 40, rank: 1, leader: "甲" },
  { code: "BK0473", name: "证券", change_pct: 1.8, up_count: 90, down_count: 30, rank: 2, leader: "乙" },
  { code: "BK0475", name: "银行", change_pct: 1.2, up_count: 30, down_count: 10, rank: 3, leader: "丙" },
  { code: "BK1031", name: "光伏设备", change_pct: -0.6, up_count: 40, down_count: 90, rank: 20, leader: "丁" },
];
const FUND = [
  { code: "BK1036", name: "半导体", main_net: 1_200_000_000, main_pct: 2.1, rank: 1 },
  { code: "BK0475", name: "银行", main_net: 800_000_000, main_pct: 1.0, rank: 2 },
  { code: "BK0473", name: "证券", main_net: -200_000_000, main_pct: -0.4, rank: 30 },
];
// getbkzj 备源行:f62 同口径,但该接口不给板块涨跌% 与净占比 → 只有 main_net(其余留空,不填 0)
const BKZJ_FUND = [
  { code: "BK1036", name: "半导体", main_net: 1_200_000_000, rank: 1 },
  { code: "BK0475", name: "银行", main_net: 800_000_000, rank: 2 },
  { code: "BK0473", name: "证券", main_net: -200_000_000, rank: 30 },
];
const ROT_DATES = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"];
const ROT = {
  dates: ROT_DATES,
  themes: [
    { tag: "固态电池", status: "连续 4 天", active_days: 4, top3_days: 4, series: [0, 7, 4, 5, 4], ranks: [null, 1, 2, 1, 1] },
    { tag: "AI漫剧", status: "隔 1 天回流", active_days: 2, top3_days: 1, series: [null, 1, null, 2, 3], ranks: [null, 14, null, 3, 1] },
  ],
};

test("板块热度:视图已登记;参数不对什么都不取", async () => {
  assert.ok(listViews().some((v) => v.id === "shortline_sector_heat" && v.label === "板块热度"));
  const ctx = fakeCtx();
  try {
    const bad: Record<string, string>[] = [{ date: "" }, { date: "2026-13-40" }, { date: "2026-10-10", refresh: "2" }, { date: "2026-10-11" }];
    for (const q of bad) {
      await assert.rejects(sectorHeat(ctx, q, sig(), NOW), (e: unknown) => e instanceof ServiceError && e.code === "bad_query");
    }
    assert.equal(ctx.calls().length, 0);
  } finally { cleanup(ctx); }
});

test("热度分:名次分并列同名次、单项 0.5;缺的维度按其余权重归一;全缺不算", () => {
  assert.deepEqual(rankScores([10, 20, 20, 5]), [0.3333, 1, 1, 0], "1224 式名次:(4−3)/3、(4−1)/3");
  assert.deepEqual(rankScores([7, null]), [0.5, null], "只有一条有值给 0.5,缺的保持缺");
  assert.deepEqual(rankScores([null, null]), [null, null]);
  const h = heatFrom({ limit_up: 1, seal: 0.5 });
  assert.equal(h.heat, 80, "(0.3×1 + 0.2×0.5) ÷ 0.5 × 100");
  assert.deepEqual(h.used, ["limit_up", "seal"]);
  assert.deepEqual(h.missing, ["board_change", "main_net"]);
  assert.equal(heatFrom({}).heat, null);
  assert.equal(heatFrom({ limit_up: null }).heat, null);
});

test("板块名从证据 note 里拆;拆不出算缺", () => {
  assert.equal(boardNameOf("半导体 排名 3 领涨 甲"), "半导体");
  assert.equal(boardNameOf("银行 排名 1"), "银行");
  assert.equal(boardNameOf(undefined), "");
  assert.equal(boardNameOf(7), "");
});

test("板块热度:当天四个源拼一张榜;实时榜并进没涨停的行业;缺维度按其余归一并标注;题材轮动单列", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ facts: FACTS, comp: COMP, fund: FUND, rotation: ROT });
    const r = await sectorHeat(ctx, { date: "2026-10-10" }, sig(), NOW);
    assert.ok(r.available);
    assert.deepEqual([r.theme_count, r.concentration], [3, 0.58]);
    const by = Object.fromEntries(r.rows.map((x) => [x.sector, x]));
    // 半导体:三张表都对上名字(facts 按行业名、实时榜按 note 里的板块名)
    assert.deepEqual([by["半导体"]!.limit_up, by["半导体"]!.highest, by["半导体"]!.broken_rate, by["半导体"]!.first_seal], [7, 4, 0.22, "093512"]);
    assert.equal(by["半导体"]!.board_code, "BK1036");
    assert.equal(by["半导体"]!.change_pct, 3.2);
    assert.deepEqual([by["半导体"]!.up_count, by["半导体"]!.down_count], [180, 40]);
    assert.equal(by["半导体"]!.main_net, 1.2e9);
    assert.equal(by["半导体"]!.heat, 90, "四个维度:涨停/涨跌/主力都第 1、封板质量第 2 → 0.3+0.25+0.25+0.1");
    // 排序:热度高的在前
    assert.equal(r.rows[0]!.sector, "半导体");
    const heats = r.rows.map((x) => x.heat ?? -1);
    assert.deepEqual(heats, [...heats].sort((a, b) => b - a));
    // 银行:没涨停,靠行业涨跌 / 主力净额进榜 → 涨停与封板两维是「缺」,按其余权重归一
    assert.ok(by["银行"], "实时榜前 10 并进榜的单位");
    assert.equal(by["银行"]!.limit_up, null);
    assert.deepEqual(by["银行"]!.missing, ["limit_up", "seal"]);
    assert.notEqual(by["银行"]!.heat, null);
    assert.ok(by["银行"]!.row_note.includes("缺 涨停只数、封板质量"));
    // 题材轮动单列(标签口径,和行业不合并)
    assert.ok(r.rotation.available);
    assert.equal(r.rotation.topics[0]!.tag, "固态电池");
    assert.equal(r.rotation.topics[0]!.latest, 4);
    assert.equal(r.rotation.topics[1]!.tag, "AI漫剧");
    assert.equal(r.rotation.latest_date, "2026-10-09");
    assert.deepEqual(r.gaps, []);
    assert.ok(r.summary.includes("半导体"));
    assert.ok(r.timeliness.includes("分钟级延迟"), "时效声明要在结果里");
    assert.equal(Object.values(r.weights).reduce((a, b) => a + b, 0), 1);
  } finally { cleanup(ctx); }
});

test("板块热度:历史日期不取实时榜;只按涨停结构算;缺口写明原因", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ facts: FACTS, comp: COMP, fund: FUND, rotation: ROT });
    const r = await sectorHeat(ctx, { date: "2026-10-09" }, sig(), NOW);
    assert.deepEqual(ctx.calls().map((c) => c.ep).sort(), ["cn_shortline_facts", "cn_shortline_theme_rotation"], "实时榜两个端点不取");
    assert.ok(r.gaps.some((g) => g.includes("实时榜") && g.includes("只按涨停结构维度算")));
    const by = Object.fromEntries(r.rows.map((x) => [x.sector, x]));
    assert.equal(by["银行"], undefined, "榜的单位只来自涨停结构");
    assert.equal(by["半导体"]!.change_pct, null);
    assert.equal(by["半导体"]!.main_net, null);
    assert.ok(by["半导体"]!.row_note.includes("行业涨跌") && by["半导体"]!.row_note.includes("主力净流入"));
    assert.equal(by["半导体"]!.heat, 80, "(0.3×1 + 0.2×0.5) ÷ 0.5 × 100");
    assert.equal(r.rows[0]!.sector, "半导体");
    assert.ok(r.available);
  } finally { cleanup(ctx); }
});

test("板块热度:源失败逐条写缺口不填 0;资金流没取全也写;都失败时 available=false 说明原因", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ facts: null, comp: null, fund: null, rotation: ROT, facts_err: "东财涨停池为空" });
    const r = await sectorHeat(ctx, { date: "2026-10-10" }, sig(), NOW);
    assert.equal(r.available, false);
    assert.ok(r.reason?.includes("缺口"));
    assert.ok(r.gaps.some((g) => g.includes("涨停结构") && g.includes("东财涨停池为空")));
    assert.ok(r.gaps.some((g) => g.includes("行业板块对比") && g.includes("东财行业榜为空")));
    assert.ok(r.gaps.some((g) => g.includes("板块资金流")));
    assert.ok(r.rotation.available && r.rotation.topics.length === 2, "轮动好的照常列");
    assert.equal(r.rows.length, 0);

    ctx.setCfg({ facts: FACTS, comp: COMP, fund: FUND, rotation: ROT, fund_partial: "上游共 86 个板块,应取 50 个,分页中途断了,只拿到 30 个" });
    const r2 = await sectorHeat(ctx, { date: "2026-10-10" }, sig(), NOW);
    assert.ok(r2.available);
    assert.ok(r2.gaps.some((g) => g.includes("资金流今日榜没取全") && g.includes("只拿到 30 个")));

    // 涨停池空(非交易日):实时榜照常进榜,行业结构缺口写明。
    // refresh=1 强制现取 —— 同一天的 prefer_cache 会读到 r2 那次的快照信封
    ctx.setCfg({ facts: { count: 0, concentration: null, themes: [] }, comp: COMP, fund: FUND, rotation: ROT });
    const r3 = await sectorHeat(ctx, { date: "2026-10-10", refresh: "1" }, sig(), NOW);
    assert.ok(r3.gaps.some((g) => g.includes("没算出行业结构")));
    assert.ok(r3.available);
    assert.ok(r3.rows.some((x) => x.sector === "银行" && x.limit_up === null));
  } finally { cleanup(ctx); }
});

test("题材轮动:真实信封是 result.rotation 嵌套;源给 available=false 时缺口带源的话;平铺旧形状按结构缺失报", async () => {
  const ctx = fakeCtx();
  try {
    // 主用例的嵌套形状已由「当天四个源拼一张榜」覆盖;这里钉住两种坏形状。
    ctx.setCfg({ facts: FACTS, comp: COMP, fund: FUND, rotation: ROT, rotation_bare: true });
    const r = await sectorHeat(ctx, { date: "2026-10-10" }, sig(), NOW);
    assert.ok(r.gaps.some((g) => g.includes("题材轮动没算出来") && g.includes("没返回结果结构")), "平铺形状没有 rotation 块 → 结构缺口");
    assert.equal(r.rotation.available, false);
    assert.ok(r.rows.length > 0, "轮动缺结构不影响热度榜");

    ctx.setCfg({ facts: FACTS, comp: COMP, fund: FUND, rotation: { available: false, reason: "2026-10-10 还没收盘:题材轮动按收盘后的涨停池算,收盘后再看" } });
    const r2 = await sectorHeat(ctx, { date: "2026-10-10", refresh: "1" }, sig(), NOW);
    assert.ok(r2.gaps.some((g) => g.includes("题材轮动没算出来") && g.includes("还没收盘")), "缺口带上源给的原因");
    assert.equal(r2.rotation.reason, "2026-10-10 还没收盘:题材轮动按收盘后的涨停池算,收盘后再看");
    assert.deepEqual(r2.rotation.topics, []);
  } finally { cleanup(ctx); }
});

test("板块热度:资金流主通道失败 → getbkzj 备源接住(净额照出、净占比留空、三处标注);两通道都失败 → 两条缺口", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ facts: FACTS, comp: COMP, fund: null, fund_err: "东财 clist 通道挂了", fund_bkzj: BKZJ_FUND, rotation: ROT });
    const r = await sectorHeat(ctx, { date: "2026-10-10" }, sig(), NOW);
    assert.ok(r.available);
    const by = Object.fromEntries(r.rows.map((x) => [x.sector, x]));
    assert.equal(by["半导体"]!.main_net, 1.2e9, "备源主力净额同口径(f62)");
    assert.equal(by["半导体"]!.main_pct, null, "getbkzj 不给净占比 → 留空不填 0");
    assert.ok(r.gaps.some((g) => g.includes("板块资金流今日榜没取到") && g.includes("东财 clist 通道挂了")), "主通道失败照写缺口");
    assert.ok(!r.gaps.some((g) => g.includes("备源也没取到")), "备源接住就不报备源失败");
    assert.ok(r.source.includes("getbkzj 备源"));
    assert.ok(r.note.includes("留空,不填 0"));
    assert.ok(r.timeliness.includes("300 秒"));
    // Promise.all 并行 → 只断言调了哪些端点(多重集);主在备前的顺序由 grabFund 的 await 保证
    assert.deepEqual(ctx.calls().map((c) => c.ep).sort(), ["cn_shortline_facts", "cn_shortline_theme_rotation", "em_board_fund_flow", "em_board_fund_flow_bkzj", "em_industry_comparison"], "主失败才打备源");

    ctx.clearCalls();
    ctx.setCfg({ facts: FACTS, comp: COMP, fund: null, fund_err: "东财 clist 通道挂了", fund_bkzj: null, bkzj_err: "getbkzj 也连不上", rotation: ROT });
    const r2 = await sectorHeat(ctx, { date: "2026-10-10", refresh: "1" }, sig(), NOW);
    assert.ok(r2.gaps.some((g) => g.includes("板块资金流今日榜没取到") && g.includes("东财 clist 通道挂了")));
    assert.ok(r2.gaps.some((g) => g.includes("getbkzj 备源也没取到") && g.includes("getbkzj 也连不上")), "两条缺口各写各的原因");
    assert.ok(!r2.source.includes("getbkzj 备源"), "备源没接住,标注不冒充");
    const by2 = Object.fromEntries(r2.rows.map((x) => [x.sector, x]));
    assert.equal(by2["半导体"]!.main_net, null, "两通道都失败 → 主力净流入是缺,不填 0");
  } finally { cleanup(ctx); }
});
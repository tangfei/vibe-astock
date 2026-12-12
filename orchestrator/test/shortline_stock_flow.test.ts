// 个股资金流榜(资金流向 tab 的「个股」子视图):快照时效是测出来的(cached / fetched_at → 时刻 + 已过分钟数),
// 纪律:缺主力净额的个股不进榜(记「缺」不填 0);一头失败另一头仍显示、缺口逐条写原因;当下口径,date 忽略。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { stockFlow, STOCK_FLOW_TOP, STOCK_FLOW_TOP_N } from "../src/finance/shortline/stock_flow.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const sig = () => new AbortController().signal;
type Call = { ep: string; args: Record<string, unknown> };

// ── 注册表用真仓库的:em_stock_fund_flow_rank 已进 registry.json(args 声明 direction / top_n),
//    assertArgs 按注册表声明放行 —— 测试直接验真声明,不在临时副本里补键(补键会掩盖注册表漏声明这类回归) ──

// ── 假取数器(协议同 fetch_endpoint.py:--endpoint --args --out-dir,stdout 一个信封;cfg.json 在 cwd=repoRoot) ──
// 信封形状照已落地的 mapper:record_key=代码,note=「名称(代码);行业=…;净流入榜/净流出榜第 N 名(全市场 M 只)」,
// 名称不单独给字段(在 note 里),字段 main_net(元)/main_pct(%)/change_pct(%)/price/amount/mcap(元)/industry(文本,空的不发)
const FAKE = String.raw`import json,sys
a=sys.argv; ep=a[a.index('--endpoint')+1]
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
if ep=='em_stock_fund_flow_rank':
  d=args.get('direction')
  f=cfg.get(d)
  if f is None:
    print(json.dumps({'status':'failed','reason':cfg.get('err_'+d) or '资金流榜为空','evidence':[]},ensure_ascii=False)); sys.exit(3)
  label='净流入榜' if d=='in' else '净流出榜'
  total=cfg.get('total',len(f))
  evs=[]
  for b in f:
    rk=str(b['code']); ind=b.get('industry')
    note='%s(%s);%s;%s第 %s 名(全市场 %s 只)'%(b.get('name') or b['code'],rk,'行业='+str(ind) if ind else '行业没取到',label,b.get('rank','?'),total)
    if ind: evs.append({'field':'industry','value':ind,'record_key':rk,'note':note})
    for src in ('main_net','main_pct','change_pct','price','amount','mcap'):
      if b.get(src) is not None: evs.append({'field':src,'value':b[src],'record_key':rk,'note':note})
  st='ok'; miss=[]
  if cfg.get('partial_'+d): st='partial'; miss=[{'field':'main_net','reason':cfg['partial_'+d]}]
  print(json.dumps({'status':st,'extra':{'direction':d,'total':total,'expected':args.get('top_n'),'returned':len(f)},'evidence':evs,'missing':miss},ensure_ascii=False))
  sys.exit(2 if st=='partial' else 0)
if ep=='tx_stock_fund_flow_rank':
  d=args.get('direction')
  f=cfg.get('tx_'+d)
  if f is None:
    print(json.dumps({'status':'failed','reason':cfg.get('tx_err_'+d) or '腾讯备源榜为空','evidence':[]},ensure_ascii=False)); sys.exit(3)
  label='净流入榜' if d=='in' else '净流出榜'
  total=cfg.get('total',len(f))
  evs=[]; miss=[]
  for b in f:
    rk=str(b['code'])
    note='%s(%s);行业没取到;%s第 %s 名(全市场 %s 只)'%(b.get('name') or b['code'],rk,label,b.get('rank','?'),total)
    for src in ('main_net','main_pct','change_pct','price','amount','mcap'):
      if b.get(src) is not None: evs.append({'field':src,'value':b[src],'record_key':rk,'note':note})
    miss.append({'field':'industry','reason':'第 %s 名 %s:行业(f100)没取到'%(b.get('rank','?'),rk)})
  print(json.dumps({'status':'partial','extra':{'direction':d,'total':total,'expected':args.get('top_n'),'returned':len(f)},'evidence':evs,'missing':miss},ensure_ascii=False))
  sys.exit(2)
print(json.dumps({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},ensure_ascii=False)); sys.exit(3)
`;

function fakeCtx(): ServiceContext & { setCfg(c: unknown): void; calls(): Call[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-stockflow-"));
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

// ── 夹具:流入榜 12 只读到主力净额(前 10 进榜)+ 1 只净额没读到;流出榜 12 只 ──
const IN = [
  { code: "600839", name: "四川长虹", industry: "黑色家电", main_net: 1_801_869_776, main_pct: 20.1, change_pct: 4.2, price: 8.9, amount: 8_960_000_000, mcap: 65_000_000_000, rank: 1 },
  { code: "002371", name: "北方华创", industry: "半导体", main_net: 1_200_000_000, main_pct: 12.5, change_pct: 3.2, price: 410.0, amount: 9_600_000_000, mcap: 210_000_000_000, rank: 2 },
  { code: "600519", name: "贵州茅台", industry: "白酒Ⅱ", main_net: 900_000_000, main_pct: 8.0, change_pct: 1.1, price: 1500.0, amount: 11_200_000_000, mcap: 1_880_000_000_000, rank: 3 },
  { code: "300750", name: "宁德时代", industry: "电池", main_net: 600_000_000, main_pct: 5.5, change_pct: 2.0, price: 210.0, amount: 10_900_000_000, mcap: 820_000_000_000, rank: 4 },
  { code: "601127", name: "赛力斯", industry: "汽车整车", main_net: 400_000_000, main_pct: 9.9, change_pct: 5.1, price: 130.0, amount: 4_000_000_000, mcap: 196_000_000_000, rank: 5 },
  { code: "002594", name: "比亚迪", industry: "汽车整车", main_net: 300_000_000, main_pct: 4.4, change_pct: 1.8, price: 260.0, amount: 6_800_000_000, mcap: 756_000_000_000, rank: 6 },
  { code: "600036", name: "招商银行", industry: "银行Ⅱ", main_net: 200_000_000, main_pct: 3.1, change_pct: 0.8, price: 35.0, amount: 6_400_000_000, mcap: 880_000_000_000, rank: 7 },
  { code: "601899", name: "紫金矿业", industry: "工业金属", main_net: 150_000_000, main_pct: 6.2, change_pct: 2.5, price: 18.0, amount: 2_400_000_000, mcap: 470_000_000_000, rank: 8 },
  { code: "000063", name: "中兴通讯", industry: "通信设备", main_net: 100_000_000, main_pct: 2.2, change_pct: null, price: 32.0, amount: 4_500_000_000, mcap: 153_000_000_000, rank: 9 },
  { code: "600900", name: "长江电力", main_net: 50_000_000, main_pct: 1.1, change_pct: 0.3, price: 28.0, amount: null, mcap: null, rank: 10 },
  { code: "600030", name: "中信证券", industry: "证券Ⅱ", main_net: 30_000_000, main_pct: 0.8, change_pct: 0.5, price: 26.0, amount: 3_700_000_000, mcap: 387_000_000_000, rank: 11 },
  { code: "601318", name: "中国平安", industry: "保险Ⅱ", main_net: 10_000_000, main_pct: 0.3, change_pct: 0.2, price: 55.0, amount: 3_300_000_000, mcap: 600_000_000_000, rank: 12 },
];
const IN_NO_NET = { code: "600000", name: "浦发银行", industry: "银行Ⅱ", main_pct: 0.4, change_pct: 0.6, price: 10.0, amount: 900_000_000, mcap: 290_000_000_000, rank: 13 };
const OUT = [
  { code: "000158", name: "常山北明", industry: "软件", main_net: -970_210_400, main_pct: -9.01, change_pct: -4.3, price: 12.0, amount: 10_700_000_000, mcap: 15_000_000_000, rank: 1 },
  { code: "002460", name: "赣锋锂业", industry: "能源金属", main_net: -800_000_000, main_pct: -7.5, change_pct: -3.1, price: 32.0, amount: 10_600_000_000, mcap: 65_000_000_000, rank: 2 },
  { code: "300059", name: "东方财富", industry: "证券Ⅱ", main_net: -600_000_000, main_pct: -5.2, change_pct: -2.2, price: 18.0, amount: 11_500_000_000, mcap: 284_000_000_000, rank: 3 },
  { code: "601012", name: "隆基绿能", industry: "光伏设备", main_net: -450_000_000, main_pct: -6.1, change_pct: -2.8, price: 15.0, amount: 7_300_000_000, mcap: 114_000_000_000, rank: 4 },
  { code: "002475", name: "立讯精密", industry: "消费电子", main_net: -300_000_000, main_pct: -3.3, change_pct: -1.5, price: 30.0, amount: 9_000_000_000, mcap: 214_000_000_000, rank: 5 },
  { code: "600438", name: "通威股份", industry: "光伏设备", main_net: -200_000_000, main_pct: -4.0, change_pct: -1.9, price: 26.0, amount: 5_000_000_000, mcap: 117_000_000_000, rank: 6 },
  { code: "000725", name: "京东方A", industry: "光学光电子", main_net: -150_000_000, main_pct: -2.6, change_pct: -1.1, price: 4.0, amount: 5_700_000_000, mcap: 148_000_000_000, rank: 7 },
  { code: "601766", name: "中国中车", industry: "轨交设备", main_net: -100_000_000, main_pct: -2.0, change_pct: -0.8, price: 6.0, amount: 5_000_000_000, mcap: 172_000_000_000, rank: 8 },
  { code: "600585", name: "海螺水泥", industry: "水泥", main_net: -80_000_000, main_pct: -3.5, change_pct: -1.3, price: 22.0, amount: 2_300_000_000, mcap: 116_000_000_000, rank: 9 },
  { code: "601088", name: "中国神华", industry: "煤炭开采", main_net: -50_000_000, main_pct: -1.2, change_pct: -0.5, price: 38.0, amount: 4_100_000_000, mcap: 755_000_000_000, rank: 10 },
  { code: "600028", name: "中国石化", industry: "炼化及贸易", main_net: -30_000_000, main_pct: -0.9, change_pct: -0.3, price: 6.0, amount: 3_300_000_000, mcap: 484_000_000_000, rank: 11 },
  { code: "601988", name: "中国银行", industry: "银行Ⅱ", main_net: -10_000_000, main_pct: -0.4, change_pct: -0.1, price: 5.0, amount: 2_500_000_000, mcap: 1_640_000_000_000, rank: 12 },
];
// 腾讯备源行:主力净额 = zljlr(源层已 万元 × 1e4 → 元,与东财 f62 实测近乎一致但非同源);
// 腾讯没有 f100 → 行业逐行缺(mapper 记 missing、信封 partial,页面打「缺行业」badge)
const TX_IN = [
  { code: "600839", name: "四川长虹", main_net: 1_800_000_000, main_pct: 20.0, change_pct: 4.1, price: 8.9, amount: 8_900_000_000, mcap: 64_000_000_000, rank: 1 },
  { code: "002371", name: "北方华创", main_net: 1_190_000_000, main_pct: 12.4, change_pct: 3.0, price: 408.0, amount: 9_500_000_000, mcap: 208_000_000_000, rank: 2 },
  { code: "600519", name: "贵州茅台", main_net: 890_000_000, main_pct: 7.9, change_pct: 1.0, price: 1498.0, amount: 11_100_000_000, mcap: 1_870_000_000_000, rank: 3 },
];
const TX_OUT = [
  { code: "000158", name: "常山北明", main_net: -965_000_000, main_pct: -8.9, change_pct: -4.2, price: 12.0, amount: 10_600_000_000, mcap: 15_000_000_000, rank: 1 },
  { code: "002460", name: "赣锋锂业", main_net: -795_000_000, main_pct: -7.4, change_pct: -3.0, price: 32.0, amount: 10_500_000_000, mcap: 64_000_000_000, rank: 2 },
];

test("个股资金流:视图已登记;refresh 不对不取数;date / days 忽略(当下口径);两头各要 top_n=100", async () => {
  assert.ok(listViews().some((v) => v.id === "shortline_stock_flow" && v.label === "个股资金流"));
  assert.equal(STOCK_FLOW_TOP, 10, "各切前 10");
  assert.equal(STOCK_FLOW_TOP_N, 100, "每方向向上游要前 100");
  const ctx = fakeCtx();
  try {
    await assert.rejects(stockFlow(ctx, { refresh: "2" }, sig()), (e: unknown) => e instanceof ServiceError && e.code === "bad_query");
    assert.equal(ctx.calls().length, 0);
    ctx.setCfg({ in: IN, out: OUT });
    const r = await stockFlow(ctx, { date: "乱给的", days: "9" }, sig());
    assert.ok(r.available);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_stock_fund_flow_rank", "em_stock_fund_flow_rank"]);
    assert.deepEqual(ctx.calls()[0]!.args, { direction: "in", top_n: STOCK_FLOW_TOP_N });
    assert.deepEqual(ctx.calls()[1]!.args, { direction: "out", top_n: STOCK_FLOW_TOP_N });
  } finally { cleanup(ctx); }
});

test("个股资金流:流入流出各按主力净额排;缺净额的不进榜;快照时刻与分钟数在结果里", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ in: [...IN, IN_NO_NET], out: OUT });
    const r = await stockFlow(ctx, {}, sig());
    assert.ok(r.available);
    assert.equal(r.listed_in, 12);
    assert.equal(r.listed_out, 12);
    assert.deepEqual(r.top_in.map((x) => x.name), ["四川长虹", "北方华创", "贵州茅台", "宁德时代", "赛力斯", "比亚迪", "招商银行", "紫金矿业", "中兴通讯", "长江电力"]);
    assert.deepEqual(r.top_in.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const first = r.top_in[0]!;
    assert.deepEqual([first.code, first.name, first.industry, first.main_net, first.main_pct, first.change_pct, first.price], ["600839", "四川长虹", "黑色家电", 1_801_869_776, 20.1, 4.2, 8.9]);
    assert.equal(first.amount, 8_960_000_000);
    assert.equal(first.mcap, 65_000_000_000);
    // 停牌 / 没读到的字段是 null,不填 0
    assert.equal(r.top_in[8]!.change_pct, null, "没读到的涨跌幅是 null");
    assert.equal(r.top_in[9]!.amount, null);
    assert.equal(r.top_in[9]!.mcap, null);
    assert.equal(r.top_in[9]!.industry, null, "行业没读到是 null(页面打 badge 不留空,不编一个)");
    assert.deepEqual(r.top_out.slice(0, 3).map((x) => x.name), ["常山北明", "赣锋锂业", "东方财富"], "流出榜按主力净额从小到大");
    assert.equal(r.top_out[0]!.main_net, -970_210_400);
    assert.ok(![...r.top_in, ...r.top_out].some((x) => x.code === "600000"), "缺主力净额的个股不进榜,不填 0");
    assert.equal(r.snapshot.cached, false);
    assert.ok(r.snapshot.fetched_at, "快照时刻要写出来");
    assert.match(r.snapshot.clock!, /^\d{2}:\d{2}$/, "北京时间 HH:MM");
    assert.ok(r.snapshot.age_minutes !== null && r.snapshot.age_minutes <= 1);
    assert.deepEqual(r.gaps, []);
    assert.ok(r.summary.includes("四川长虹"));
    assert.ok(r.summary.includes("常山北明"));
    assert.ok(r.timeliness.includes("分钟级延迟"), "时效声明要在结果里");
    assert.ok(r.note.includes("不填 0"));
    assert.ok(r.note.includes("超大单 + 大单净流入"), "口径:主力净额 = 超大单 + 大单净流入");
    assert.ok(r.source.includes("em_stock_fund_flow_rank"));
  } finally { cleanup(ctx); }
});

test("快照:缓存上限内复用(端点 5 分钟;标 cached、时刻是原来那次);refresh=1 现取", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ in: IN, out: OUT });
    const r1 = await stockFlow(ctx, {}, sig());
    assert.equal(r1.snapshot.cached, false);
    const r2 = await stockFlow(ctx, {}, sig());
    assert.equal(r2.snapshot.cached, true, "第二次复用快照");
    assert.equal(r2.snapshot.fetched_at, r1.snapshot.fetched_at, "复用时的时刻是原来那次取到的");
    const r3 = await stockFlow(ctx, { refresh: "1" }, sig());
    assert.equal(r3.snapshot.cached, false);
    assert.equal(ctx.calls().length, 4, "复用那次没打上游(2+0+2)");
  } finally { cleanup(ctx); }
});

test("一头失败另一头仍显示;缺口写原因不填 0;没取全也写;两头都失败不算 available", async () => {
  const ctx = fakeCtx();
  try {
    // 流入榜失败:流出榜照常显示,缺口写原因
    ctx.setCfg({ in: null, err_in: "东财资金流页面打不开", out: OUT });
    const r = await stockFlow(ctx, {}, sig());
    assert.ok(r.available, "一头失败另一头仍显示");
    assert.equal(r.listed_in, 0);
    assert.deepEqual(r.top_in, []);
    assert.equal(r.listed_out, 12);
    assert.equal(r.top_out.length, 10);
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流入榜没取到") && g.includes("东财资金流页面打不开")));
    assert.ok(r.snapshot.fetched_at, "失败那头也记下取数时刻");

    // 没取全(partial):缺口写原因
    ctx.setCfg({ in: IN.slice(0, 3), out: OUT.slice(0, 3), partial_in: "上游共 5935 只,应取 100 只,分页中途断了,只拿到 3 只" });
    const r2 = await stockFlow(ctx, { refresh: "1" }, sig());
    assert.ok(r2.available);
    assert.ok(r2.gaps.some((g) => g.includes("个股资金流流入榜没取全") && g.includes("只拿到 3 只")));

    // 有行但主力净额全缺:不算 available,缺口写明(不填 0)
    ctx.setCfg({ in: [IN_NO_NET], out: [IN_NO_NET] });
    const r3 = await stockFlow(ctx, { refresh: "1" }, sig());
    assert.equal(r3.available, false);
    assert.equal(r3.listed_in, 0);
    assert.equal(r3.listed_out, 0);
    assert.ok(r3.gaps.some((g) => g.includes("主力净额一条都没读到")));

    // 两头都失败:available=false,原因写缺口数(每头主 + 备各一条)
    ctx.setCfg({ in: null, err_in: "东财超时", out: null, err_out: "东财超时" });
    const r4 = await stockFlow(ctx, { refresh: "1" }, sig());
    assert.equal(r4.available, false);
    assert.ok(r4.reason?.includes("缺口"));
    assert.deepEqual([r4.top_in, r4.top_out, r4.listed_in, r4.listed_out], [[], [], 0, 0]);
    assert.equal(r4.gaps.length, 4, "两头 ×(主 + 腾讯备源)各写一条");
    assert.ok(r4.source.includes("em_stock_fund_flow_rank") && !r4.source.includes("腾讯"), "都没成功:source 维持主路径原文");
  } finally { cleanup(ctx); }
});

test("一头主一头备:流入榜经腾讯备源(direction / top_n 同传),流出榜照走主通道;口径标注只写那一头", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ in: null, err_in: "东财 clist 挂了", tx_in: TX_IN, out: OUT });
    const r = await stockFlow(ctx, {}, sig());
    assert.ok(r.available);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_stock_fund_flow_rank", "tx_stock_fund_flow_rank", "em_stock_fund_flow_rank"], "只有失败的那头打备源");
    assert.deepEqual(ctx.calls()[1]!.args, { direction: "in", top_n: STOCK_FLOW_TOP_N }, "direction / top_n 与主端点同传");
    assert.equal(r.listed_in, 3);
    assert.deepEqual(r.top_in.map((x) => x.name), ["四川长虹", "北方华创", "贵州茅台"]);
    assert.equal(r.top_in[0]!.industry, null, "腾讯没有 f100 → 行业没读到是 null(页面打「缺行业」badge,不编一个)");
    assert.equal(r.listed_out, 12, "另一头照走主通道");
    // 缺口:主通道原因照写;备源信封 partial(行业逐行缺)也写
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流入榜没取到") && g.includes("东财 clist 挂了")));
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流入榜没取全") && g.includes("行业(f100)没取到")));
    // 标注只写经备源的那头(一头主一头备照实说)
    assert.ok(r.source.includes("本次 流入榜 经腾讯备源") && r.source.includes("tx_stock_fund_flow_rank"));
    assert.ok(r.note.includes("本次 流入榜 经腾讯备源") && r.note.includes("zljlr") && r.note.includes("缺行业"));
    assert.ok(r.timeliness.includes("本次 流入榜 经腾讯备源") && r.timeliness.includes("不落快照"));
    assert.ok(!r.source.includes("流出榜 经腾讯备源"), "没走备源的那头不标注");
  } finally { cleanup(ctx); }
});

test("两头都走腾讯备源:标注写清两头;行业照实是「缺」;快照时刻用备源那次", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ in: null, err_in: "东财 clist 挂了", tx_in: TX_IN, out: null, err_out: "东财超时", tx_out: TX_OUT });
    const r = await stockFlow(ctx, {}, sig());
    assert.ok(r.available);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_stock_fund_flow_rank", "tx_stock_fund_flow_rank", "em_stock_fund_flow_rank", "tx_stock_fund_flow_rank"]);
    assert.equal(r.listed_in, 3);
    assert.equal(r.listed_out, 2);
    assert.deepEqual([r.top_in[0]!.name, r.top_out[0]!.name], ["四川长虹", "常山北明"]);
    // 缺口:两头主通道原因照写;备源信封 partial(行业逐行缺)两头也写
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流入榜没取到") && g.includes("东财 clist 挂了")));
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流出榜没取到") && g.includes("东财超时")));
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流入榜没取全") && g.includes("行业(f100)没取到")));
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流出榜没取全")));
    assert.ok(!r.gaps.some((g) => g.includes("腾讯备源也没取到")), "备源成功了就不写备源缺口");
    assert.ok(r.source.includes("本次 流入榜 / 流出榜 经腾讯备源"), "两头都备时照实写两头");
    assert.ok(r.note.includes("流入榜 / 流出榜"));
    assert.ok(r.timeliness.includes("流入榜 / 流出榜"));
    assert.ok(r.snapshot.fetched_at);
  } finally { cleanup(ctx); }
});

test("腾讯备源不落快照:连续两次调用,第二次照实现取 —— 时效声明如实说,不吹「复用窗口不变」", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ in: null, err_in: "东财 clist 挂了", tx_in: TX_IN, out: null, err_out: "东财超时", tx_out: TX_OUT });
    await stockFlow(ctx, {}, sig());
    await stockFlow(ctx, {}, sig());
    assert.deepEqual(ctx.calls().map((c) => c.ep), [
      "em_stock_fund_flow_rank", "tx_stock_fund_flow_rank", "em_stock_fund_flow_rank", "tx_stock_fund_flow_rank",
      "em_stock_fund_flow_rank", "tx_stock_fund_flow_rank", "em_stock_fund_flow_rank", "tx_stock_fund_flow_rank",
    ], "备源信封必为 partial(行业逐行缺)→ 不落快照 → 第二次调用仍现取;主通道失败那头同理");
  } finally { cleanup(ctx); }
});

test("两头都失败:缺口逐条写原因(每头主 + 备各一条)不填 0;三个声明维持主路径原文", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ in: null, err_in: "东财超时", tx_in: null, tx_err_in: "腾讯也超时", out: null, err_out: "东财超时", tx_out: null, tx_err_out: "腾讯也超时" });
    const r = await stockFlow(ctx, { refresh: "1" }, sig());
    assert.equal(r.available, false);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_stock_fund_flow_rank", "tx_stock_fund_flow_rank", "em_stock_fund_flow_rank", "tx_stock_fund_flow_rank"]);
    assert.equal(r.gaps.length, 4, "两头 ×(主 + 备)各写一条");
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流入榜没取到") && g.includes("东财超时")));
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流入榜腾讯备源也没取到") && g.includes("腾讯也超时")));
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流出榜没取到")));
    assert.ok(r.gaps.some((g) => g.includes("个股资金流流出榜腾讯备源也没取到")));
    assert.deepEqual([r.top_in, r.top_out, r.listed_in, r.listed_out], [[], [], 0, 0]);
    assert.ok(r.source.includes("em_stock_fund_flow_rank") && !r.source.includes("腾讯"));
    assert.ok(!r.note.includes("腾讯备源"));
    assert.ok(!r.timeliness.includes("腾讯备源"));
  } finally { cleanup(ctx); }
});
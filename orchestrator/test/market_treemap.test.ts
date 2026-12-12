// 市场云图(盯盘「市场云图」tab):注册 + metric 选 area 字段 + 非法 metric bad_query +
// 停牌 / 无报价灰显单独计数不进涨跌 + 未分组计数 + 快照时效;纪律:取不到的写缺口不填 0。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { detectPython } from "../src/init.ts";
import { marketTreemap } from "../src/finance/shortline/market_treemap.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const sig = () => new AbortController().signal;
type Call = { ep: string; args: Record<string, unknown> };

// ── 注册表用真仓库的:em_stock_industry_map 已进 registry.json(args {}、缓存 1800 秒),测试直接验真声明 ──

// ── 假取数器(协议同 fetch_endpoint.py:--endpoint --args --out-dir,stdout 一个信封;cfg.json 在 cwd=repoRoot) ──
// 信封形状照已落地的 mapper:extra = {groups:[{industry, board_code, stocks:[{code,name,pct,mcap,amount,…}]}], totals:{up,down,flat,suspended,count,uncategorized}, total}
// totals 默认按分组算(f100 为空的归「未分组」组,uncategorized = 该组只数);cfg.totals 给了就整个照用(测视图的差额兜底与声明直读两条路)
const FAKE = String.raw`import json,sys
a=sys.argv; ep=a[a.index('--endpoint')+1]
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
if ep=='em_stock_industry_map':
  g=cfg.get('groups')
  if g is None:
    print(json.dumps({'status':'failed','reason':cfg.get('err') or '云图为空','evidence':[]},ensure_ascii=False)); sys.exit(3)
  allst=[s for grp in g for s in grp.get('stocks') or []]
  tot=cfg.get('totals')
  if tot is None:
    tot={'up':sum(1 for s in allst if s.get('pct') is not None and s['pct']>0),
         'down':sum(1 for s in allst if s.get('pct') is not None and s['pct']<0),
         'flat':sum(1 for s in allst if s.get('pct')==0),
         'suspended':sum(1 for s in allst if s.get('pct') is None),
         'count':len(allst),
         'uncategorized':sum(len(grp.get('stocks') or []) for grp in g if grp.get('industry')=='未分组')}
  else:
    tot=dict(tot)
  evs=[{'field':'industry_map_count','value':tot.get('count'),'record_key':'','note':'沪深京 A 股(含北交所)全市场'},
       {'field':'industry_map_up','value':tot.get('up'),'record_key':'','note':''},
       {'field':'industry_map_down','value':tot.get('down'),'record_key':'','note':''},
       {'field':'industry_map_flat','value':tot.get('flat'),'record_key':'','note':''},
       {'field':'industry_map_suspended','value':tot.get('suspended'),'record_key':'','note':''}]
  extra={'groups':g,'totals':tot,'total':tot.get('count')}
  st='ok'; miss=[]
  if cfg.get('partial'): st='partial'; miss=[{'field':'industry_map_count','reason':cfg['partial']}]
  print(json.dumps({'status':st,'extra':extra,'evidence':evs,'missing':miss},ensure_ascii=False))
  sys.exit(2 if st=='partial' else 0)
if ep=='tx_industry_map':
  g=cfg.get('tx_groups')
  if g is None:
    print(json.dumps({'status':'failed','reason':cfg.get('tx_err') or '腾讯 hy2 打不开','evidence':[]},ensure_ascii=False)); sys.exit(3)
  allst=[s for grp in g for s in grp.get('stocks') or []]
  tot={'up':sum(1 for s in allst if s.get('pct') is not None and s['pct']>0),
       'down':sum(1 for s in allst if s.get('pct') is not None and s['pct']<0),
       'flat':sum(1 for s in allst if s.get('pct')==0),
       'suspended':sum(1 for s in allst if s.get('pct') is None),
       'count':len(allst),
       'uncategorized':sum(len(grp.get('stocks') or []) for grp in g if grp.get('industry')=='未分组')}
  st='ok'; miss=[]
  note=cfg.get('tx_board_note')
  if note: miss=[{'field':'industry_map_group','reason':note}]
  extra={'groups':g,'totals':tot,'total':tot.get('count'),'board_count':len(g),'board_note':note}
  if miss: st='partial'
  print(json.dumps({'status':st,'extra':extra,'evidence':[],'missing':miss},ensure_ascii=False))
  sys.exit(2 if st=='partial' else 0)
print(json.dumps({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},ensure_ascii=False)); sys.exit(3)
`;

function fakeCtx(): ServiceContext & { setCfg(c: unknown): void; calls(): Call[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-treemap-"));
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

// ── 夹具:两个行业分组共 6 只 —— 涨 2(3.2 / 0.8)跌 1(−1.1)平 1(0)停牌 / 无报价 2(pct=null) ──
const GROUPS = [
  { industry: "电子", board_code: "BK1201", stocks: [
    { code: "002371", name: "北方华创", pct: 3.2, mcap: 1.2e11, amount: 5e9, main_net: 2e8 },
    { code: "688981", name: "中芯国际", pct: -1.1, mcap: 6e11, amount: 3e9, main_net: -1e8 },
    { code: "300782", name: "卓胜微", pct: 0, mcap: 4e10, amount: 1e9, main_net: 0 },
    { code: "603501", name: "韦尔股份", pct: null, mcap: 8e10, amount: null, main_net: null },
  ] },
  { industry: "银行Ⅱ", board_code: "BK0475", stocks: [
    { code: "600036", name: "招商银行", pct: 0.8, mcap: 9e11, amount: 2e9, main_net: 5e7 },
    { code: "601398", name: "工商银行", pct: null, mcap: null, amount: null, main_net: null },
  ] },
];
// 腾讯 hy2 备源分组:行业 = 腾讯二级分类(≠ 东财 f100 申万式,不互相比);板块代码 = 腾讯 pt 代码
const TX_GROUPS = [
  { industry: "电子元件", board_code: "pt020101", stocks: [
    { code: "002371", name: "北方华创", pct: 2.1, mcap: 1.1e11, amount: 4e9, main_net: 2e8 },
    { code: "688981", name: "中芯国际", pct: -0.9, mcap: 5e11, amount: 3e9, main_net: -1e8 },
  ] },
  { industry: "银行", board_code: "pt020401", stocks: [
    { code: "600036", name: "招商银行", pct: 0.5, mcap: 8e11, amount: 2e9, main_net: 5e7 },
    { code: "601398", name: "工商银行", pct: null, mcap: null, amount: null, main_net: null },
  ] },
];

test("市场云图:视图已登记;非法 metric / refresh 不取数;date 忽略(当下口径);默认口径 = 总市值", async () => {
  assert.ok(listViews().some((v) => v.id === "market_treemap" && v.label === "市场云图"));
  const ctx = fakeCtx();
  try {
    const bad: Record<string, string>[] = [{ metric: "volume" }, { metric: "" }, { refresh: "2" }, { metric: "amount", refresh: "0" }];
    for (const q of bad) {
      await assert.rejects(marketTreemap(ctx, q, sig()), (e: unknown) => e instanceof ServiceError && e.code === "bad_query");
    }
    assert.equal(ctx.calls().length, 0, "参数不对什么都不取");
    ctx.setCfg({ groups: GROUPS });
    const r = await marketTreemap(ctx, { date: "乱给的", days: "9" }, sig());
    assert.ok(r.available);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_stock_industry_map"]);
    assert.equal(r.metric, "total_mv", "不给 metric 默认总市值");
    assert.equal(r.universe, "沪深京A股(含北交所)");
    // metric 选 area:total_mv → mcap(f20 元)
    assert.equal(r.groups[0]!.stocks[0]!.area, 1.2e11);
    assert.equal(r.groups[1]!.stocks[0]!.area, 9e11);
  } finally { cleanup(ctx); }
});

test("市场云图:metric=amount 选成交额;停牌 / 无报价灰显单独计数,不进涨 / 跌 / 平,不填 0", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ groups: GROUPS });
    const r = await marketTreemap(ctx, { metric: "amount" }, sig());
    assert.equal(r.metric, "amount");
    assert.equal(r.groups[0]!.stocks[0]!.area, 5e9, "面积 = 成交额(f6 元)");
    assert.equal(r.groups[0]!.stocks[3]!.area, null, "停牌那只成交额没读到 → null,不填 0");
    assert.equal(r.groups[0]!.board_code, "BK1201");
    assert.equal(r.groups[1]!.industry, "银行Ⅱ");
    // 计数:pct=null 的两只只进 suspended,不进 up / down / flat
    assert.equal(r.groups[0]!.stocks[3]!.suspended, true);
    assert.equal(r.groups[0]!.stocks[0]!.suspended, false);
    assert.deepEqual([r.totals.up, r.totals.down, r.totals.flat], [2, 1, 1]);
    assert.equal(r.totals.suspended, 2);
    assert.equal(r.totals.count, 6);
    assert.deepEqual(r.gaps, []);
    assert.ok(r.summary.includes("共 6 只"));
    assert.ok(r.summary.includes("涨 2 跌 1 平 1"));
    assert.ok(r.summary.includes("停牌/无报价 2"));
    assert.ok(r.summary.includes("面积=成交额"));
    assert.ok(r.timeliness.includes("60 秒"), "时效声明:视图 60 秒复用 + 端点 30 分钟");
    assert.ok(r.note.includes("不填 0"));
    assert.ok(r.note.includes("市场结构读数"));
    assert.ok(r.source.includes("em_stock_industry_map"));
    // 快照时效字段
    assert.equal(r.snapshot.cached, false);
    assert.ok(r.snapshot.fetched_at);
    assert.match(r.snapshot.clock!, /^\d{2}:\d{2}$/, "北京时间 HH:MM");
    assert.ok(r.snapshot.age_minutes !== null && r.snapshot.age_minutes <= 1);
  } finally { cleanup(ctx); }
});

test("市场云图:快照 60 秒内复用(标 cached、时刻是原来那次);refresh=1 强制现取", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ groups: GROUPS });
    const r1 = await marketTreemap(ctx, {}, sig());
    assert.equal(r1.snapshot.cached, false);
    const r2 = await marketTreemap(ctx, {}, sig());
    assert.equal(r2.snapshot.cached, true, "第二次复用快照(挡 15 秒轮询穿透)");
    assert.equal(r2.snapshot.fetched_at, r1.snapshot.fetched_at, "复用时的时刻是原来那次取到的");
    const r3 = await marketTreemap(ctx, { refresh: "1" }, sig());
    assert.equal(r3.snapshot.cached, false);
    assert.equal(ctx.calls().length, 2, "复用那次没打上游");
  } finally { cleanup(ctx); }
});

test("市场云图:源失败写缺口不填 0;空分组写缺口;未分组优先读端点声明(没报按总数差额);partial 也写", async () => {
  const ctx = fakeCtx();
  try {
    // 源失败:available=false,缺口写原因,计数不填 0
    ctx.setCfg({ groups: null, err: "东财全市场列表打不开" });
    const r = await marketTreemap(ctx, {}, sig());
    assert.equal(r.available, false);
    assert.ok(r.reason?.includes("缺口"));
    assert.ok(r.gaps.some((g) => g.includes("市场云图没取到") && g.includes("东财全市场列表打不开")));
    assert.deepEqual([r.groups, r.totals.up, r.totals.down, r.totals.flat], [[], null, null, null]);
    assert.equal(r.totals.count, null, "源失败一只没读到:合计记「缺」,不当 0 只");
    assert.equal(r.totals.suspended, null, "停牌计数同样记「缺」,不写 0");
    assert.ok(r.summary.includes("共 — 只"), "摘要里也不出现「共 0 只」");
    assert.equal(r.uncategorized, null, "端点没报总数 → 未分组是 null,不编一个");
    assert.ok(r.snapshot.fetched_at, "失败那次也记下取数时刻");

    // 未分组差额兜底:端点只报总数 100(没报 uncategorized),分组里只读到 6 只 → 差额 94
    ctx.setCfg({ groups: GROUPS, totals: { count: 100 } });
    const r2 = await marketTreemap(ctx, {}, sig());
    assert.equal(r2.totals.count, 100);
    assert.equal(r2.uncategorized, 94);
    assert.ok(r2.summary.includes("未分组 94"));

    // 未分组声明直读:「未分组」是端点给的实组(f100 为空归进去),差额是 0 —— 端点报 2 就用 2,不按差额算
    ctx.setCfg({ groups: [...GROUPS, { industry: "未分组", board_code: null, stocks: [
      { code: "920002", name: "万达轴承", pct: 1.0, mcap: 1e9, amount: 5e8 },
      { code: "920008", name: "无报价", pct: null, mcap: null, amount: null },
    ] }], totals: { count: 8, uncategorized: 2 } });
    const r2b = await marketTreemap(ctx, { refresh: "1" }, sig());
    assert.equal(r2b.uncategorized, 2, "端点报的未分组直接用,不按分组差额算");
    assert.ok(r2b.summary.includes("未分组 2"));
    assert.equal(r2b.groups[2]!.industry, "未分组");
    assert.equal(r2b.groups[2]!.board_code, null, "未分组没有板块代码");
    assert.equal(r2b.groups[2]!.stocks[1]!.suspended, true, "未分组里停牌那只照样灰显单独计数");

    // 空分组:写缺口,不算 available
    ctx.setCfg({ groups: [] });
    const r3 = await marketTreemap(ctx, { refresh: "1" }, sig());
    assert.equal(r3.available, false);
    assert.ok(r3.gaps.some((g) => g.includes("云图一个行业分组都没读到")));

    // 没取全(partial):缺口写原因
    ctx.setCfg({ groups: GROUPS, partial: "60 页里断了,只拿到 40 页" });
    const r4 = await marketTreemap(ctx, { refresh: "1" }, sig());
    assert.ok(r4.available);
    assert.ok(r4.gaps.some((g) => g.includes("云图没取全") && g.includes("只拿到 40 页")));
  } finally { cleanup(ctx); }
});

test("主通道失败 → 腾讯 hy2 备源成功:分组照出、口径标与标注如实(≠ 东财 f100);缺口纪律不变", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ groups: null, err: "东财 clist 挂了", tx_groups: TX_GROUPS, tx_board_note: "银行板块有一页成分没取到,该板只数可能偏少" });
    const r = await marketTreemap(ctx, {}, sig());
    assert.ok(r.available);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_stock_industry_map", "tx_industry_map"], "主失败才打备源");
    assert.equal(r.industry_caliber, "腾讯二级行业(hy2)", "口径标照实,不拿 f100 冒充");
    assert.deepEqual(r.groups.map((g) => g.industry), ["电子元件", "银行"]);
    assert.equal(r.groups[0]!.board_code, "pt020101", "板块代码 = 腾讯 pt 代码");
    // totals / 停牌计数用端点声明(pct=null 那只进 suspended,不填 0)
    assert.deepEqual([r.totals.up, r.totals.down, r.totals.flat, r.totals.suspended], [2, 1, 0, 1]);
    assert.equal(r.totals.count, 4);
    assert.equal(r.groups[1]!.stocks[1]!.suspended, true);
    // 缺口纪律不变:主通道原因照写;备源自己的 board_note 也写;备源成功就不写备源缺口
    assert.ok(r.gaps.some((g) => g.includes("市场云图没取到") && g.includes("东财 clist 挂了")));
    assert.ok(r.gaps.some((g) => g.includes("云图没取全") && g.includes("银行板块有一页成分没取到")));
    assert.ok(!r.gaps.some((g) => g.includes("备源也没取到")));
    // 标注在 source / note / timeliness 可见(口径差异写明,不互相比)
    assert.ok(r.source.includes("腾讯 hy2 备源") && r.source.includes("tx_industry_map"));
    assert.ok(r.note.includes("腾讯 hy2") && r.note.includes("与东财 f100 申万式分组不同"));
    assert.ok(r.timeliness.includes("7 分钟"), "备源取数超时放宽到 7 分钟要写明");
    assert.ok(r.snapshot.fetched_at, "备源那次的取数时刻也写进快照");
  } finally { cleanup(ctx); }
});

test("一只股落在两个板块组:计数按代码去重,与 Python 侧 totals 同口径(不数两次)", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ groups: [
      { industry: "半导体", board_code: "pt020101", stocks: [
        { code: "600001", name: "芯一", pct: 2.0, mcap: 5e11, amount: 3e9 },
        { code: "600002", name: "芯二", pct: -1.0, mcap: 2e11, amount: 1e9 },
      ] },
      { industry: "银行", board_code: "pt020401", stocks: [
        { code: "600001", name: "芯一", pct: -1.0, mcap: 5e11, amount: 3e9 },
      ] },
    ], totals: { up: 1, down: 1, flat: 0, suspended: 0, count: 2, uncategorized: 0 } });
    const r = await marketTreemap(ctx, {}, sig());
    assert.ok(r.available);
    // 600001 出现在两组:涨计数只认首次出现的那条(up),跌不再数一次 —— 去重前是 up 1 / down 2
    assert.deepEqual([r.totals.up, r.totals.down, r.totals.flat], [1, 1, 0]);
    assert.equal(r.totals.count, 2);
    assert.ok(r.summary.includes("共 2 只"));
  } finally { cleanup(ctx); }
});

test("两边都失败:缺口逐条写原因不填 0;三个声明维持主路径原文;口径标 = 东财行业(f100)", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ groups: null, err: "东财 clist 挂了", tx_groups: null, tx_err: "腾讯 hy2 也超时" });
    const r = await marketTreemap(ctx, {}, sig());
    assert.equal(r.available, false);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_stock_industry_map", "tx_industry_map"]);
    assert.equal(r.gaps.length, 2, "主 + 备各写一条");
    assert.ok(r.gaps.some((g) => g.includes("市场云图没取到") && g.includes("东财 clist 挂了")));
    assert.ok(r.gaps.some((g) => g.includes("腾讯 hy2 备源也没取到") && g.includes("腾讯 hy2 也超时")));
    assert.deepEqual([r.groups, r.totals.up, r.totals.down, r.totals.flat], [[], null, null, null]);
    assert.equal(r.totals.count, null, "合计记「缺」,不当 0 只");
    assert.equal(r.totals.suspended, null);
    assert.equal(r.uncategorized, null);
    assert.equal(r.industry_caliber, "东财行业(f100)");
    assert.ok(r.source.includes("em_stock_industry_map") && !r.source.includes("腾讯"));
    assert.ok(!r.note.includes("腾讯 hy2 备源"));
    assert.ok(!r.timeliness.includes("7 分钟"));
    assert.ok(r.snapshot.fetched_at, "失败那次也记下取数时刻");
  } finally { cleanup(ctx); }
});
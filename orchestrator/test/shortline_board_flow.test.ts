// 行业资金流今日榜(盯盘页资金流一段):快照时效是测出来的(cached / fetched_at → 时刻 + 已过分钟数),
// 纪律:缺主力净额的板块不进榜(记「缺」不填 0);源失败逐条写缺口;当下口径,date 忽略。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { boardFlow, BOARD_FLOW_TOP_N } from "../src/finance/shortline/board_flow.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const sig = () => new AbortController().signal;
type Call = { ep: string; args: Record<string, unknown> };

// ── 假取数器(协议同 fetch_endpoint.py:--endpoint --args --out-dir,stdout 一个信封;cfg.json 在 cwd=repoRoot) ──
const FAKE = String.raw`import json,sys
a=sys.argv; ep=a[a.index('--endpoint')+1]
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
if ep=='em_board_fund_flow':
  f=cfg.get('fund')
  if f is None:
    print(json.dumps({'status':'failed','reason':cfg.get('fund_err') or '资金流榜为空','evidence':[]},ensure_ascii=False)); sys.exit(3)
  evs=[]
  for b in f:
    rk='industry|'+str(b['code']); note='%s 排名 %s'%(b['name'],b.get('rank','?'))
    for src,fld in (('main_net','board_main_net_today'),('main_pct','board_main_pct_today'),('change_pct','board_change_pct_today')):
      if b.get(src) is not None: evs.append({'field':fld,'value':b[src],'record_key':rk,'note':note})
  st='ok'; miss=[]
  if cfg.get('fund_partial'): st='partial'; miss=[{'field':'board_main_net_today','reason':cfg['fund_partial']}]
  print(json.dumps({'status':st,'extra':{'board_type':'industry','period':'today','total':cfg.get('fund_total',len(f))},'evidence':evs,'missing':miss},ensure_ascii=False))
  sys.exit(2 if st=='partial' else 0)
if ep=='em_board_fund_flow_bkzj':
  f=cfg.get('bkzj')
  if f is None:
    print(json.dumps({'status':'failed','reason':cfg.get('bkzj_err') or 'getbkzj 也打不开','evidence':[]},ensure_ascii=False)); sys.exit(3)
  evs=[]
  for b in f:
    rk='industry|'+str(b['code']); note='%s 排名 %s'%(b['name'],b.get('rank','?'))
    if b.get('main_net') is not None: evs.append({'field':'board_main_net_today','value':b['main_net'],'record_key':rk,'note':note})
  print(json.dumps({'status':'ok','extra':{'board_type':'industry','period':'today','total':len(f)},'evidence':evs,'missing':[]},ensure_ascii=False))
  sys.exit(0)
print(json.dumps({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},ensure_ascii=False)); sys.exit(3)
`;

function fakeCtx(): ServiceContext & { setCfg(c: unknown): void; calls(): Call[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-boardflow-"));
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

// ── 夹具:12 个读到主力净额的板块(10 流入 + 2 流出)+ 1 个净额没读到的 ──
const FUND = [
  { code: "BK1036", name: "半导体", main_net: 1_200_000_000, main_pct: 2.1, change_pct: 3.2, rank: 1 },
  { code: "BK0475", name: "银行", main_net: 800_000_000, main_pct: 1.0, change_pct: 0.8, rank: 2 },
  { code: "BK0448", name: "证券", main_net: 350_000_000, main_pct: 0.7, change_pct: 1.1, rank: 3 },
  { code: "BK1031", name: "光伏设备", main_net: 120_000_000, main_pct: 0.5, change_pct: 0.4, rank: 4 },
  { code: "BK0459", name: "软件", main_net: 90_000_000, main_pct: 0.6, change_pct: 1.9, rank: 5 },
  { code: "BK0428", name: "食品", main_net: 60_000_000, main_pct: 0.3, change_pct: -0.2, rank: 6 },
  { code: "BK0437", name: "医药", main_net: 20_000_000, main_pct: 0.1, change_pct: 0.5, rank: 7 },
  { code: "BK0420", name: "汽车", main_net: 10_000_000, main_pct: 0.1, change_pct: 0.2, rank: 8 },
  { code: "BK0424", name: "化工", main_net: 5_000_000, main_pct: 0.05, change_pct: -0.4, rank: 9 },
  { code: "BK0477", name: "煤炭", main_net: 1_000_000, main_pct: 0.02, change_pct: 0.1, rank: 10 },
  { code: "BK0421", name: "地产", main_net: -150_000_000, main_pct: -0.6, change_pct: -1.2, rank: 100 },
  { code: "BK0473", name: "钢铁", main_net: -320_000_000, main_pct: -1.1, change_pct: -1.8, rank: 200 },
];
const NO_NET = { code: "BK0499", name: "综合", main_pct: 0.3, change_pct: 0.7, rank: 99 };
// getbkzj 备源行:f62 同口径,但该接口不给板块涨跌% 与净占比 → 只有 main_net(其余留空,不填 0)
const BKZJ_FUND = [
  { code: "BK1036", name: "半导体", main_net: 1_180_000_000, rank: 1 },
  { code: "BK0475", name: "银行", main_net: 790_000_000, rank: 2 },
  { code: "BK0448", name: "证券", main_net: 340_000_000, rank: 3 },
  { code: "BK0477", name: "煤炭", main_net: 900_000, rank: 4 },
  { code: "BK0421", name: "地产", main_net: -140_000_000, rank: 100 },
  { code: "BK0473", name: "钢铁", main_net: -310_000_000, rank: 200 },
];

test("行业资金流:视图已登记;refresh 不对不取数;date / days 忽略(当下口径)", async () => {
  assert.ok(listViews().some((v) => v.id === "shortline_board_flow" && v.label === "行业资金流"));
  const ctx = fakeCtx();
  try {
    await assert.rejects(boardFlow(ctx, { refresh: "2" }, sig()), (e: unknown) => e instanceof ServiceError && e.code === "bad_query");
    assert.equal(ctx.calls().length, 0);
    ctx.setCfg({ fund: FUND });
    const r = await boardFlow(ctx, { date: "乱给的", days: "9" }, sig());
    assert.ok(r.available);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_board_fund_flow"]);
    assert.deepEqual(ctx.calls()[0]!.args, { board_type: "industry", period: "today", top_n: BOARD_FLOW_TOP_N });
  } finally { cleanup(ctx); }
});

test("今日榜:流入流出各按主力净额排;缺净额的不进榜;快照时刻与分钟数在结果里", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ fund: [...FUND, NO_NET], fund_total: 496 });
    const r = await boardFlow(ctx, {}, sig());
    assert.ok(r.available);
    assert.equal(r.listed, 12);
    assert.equal(r.board_count, 496);
    assert.deepEqual(r.top_in.map((x) => x.name), ["半导体", "银行", "证券", "光伏设备", "软件", "食品", "医药", "汽车", "化工", "煤炭"]);
    assert.deepEqual(r.top_in.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(r.top_in[0]!.main_net, 1.2e9);
    assert.equal(r.top_in[0]!.main_pct, 2.1);
    assert.equal(r.top_in[0]!.change_pct, 3.2);
    assert.deepEqual(r.top_out.slice(0, 2).map((x) => x.name), ["钢铁", "地产"], "流出榜按主力净额从小到大");
    assert.ok(![...r.top_in, ...r.top_out].some((x) => x.code === "BK0499"), "缺主力净额的板块不进榜,不填 0");
    assert.equal(r.snapshot.cached, false);
    assert.ok(r.snapshot.fetched_at, "快照时刻要写出来");
    assert.match(r.snapshot.clock!, /^\d{2}:\d{2}$/, "北京时间 HH:MM");
    assert.ok(r.snapshot.age_minutes !== null && r.snapshot.age_minutes <= 1);
    assert.deepEqual(r.gaps, []);
    assert.ok(r.summary.includes("半导体"));
    assert.ok(r.timeliness.includes("分钟级延迟"), "时效声明要在结果里");
    assert.ok(r.note.includes("不填 0"));
    assert.ok(r.source.includes("em_board_fund_flow"));
  } finally { cleanup(ctx); }
});

test("快照:15 分钟内复用(标 cached、时刻是原来那次);refresh=1 现取", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ fund: FUND });
    const r1 = await boardFlow(ctx, {}, sig());
    assert.equal(r1.snapshot.cached, false);
    const r2 = await boardFlow(ctx, {}, sig());
    assert.equal(r2.snapshot.cached, true, "第二次复用快照");
    assert.equal(r2.snapshot.fetched_at, r1.snapshot.fetched_at, "复用时的时刻是原来那次取到的");
    const r3 = await boardFlow(ctx, { refresh: "1" }, sig());
    assert.equal(r3.snapshot.cached, false);
    assert.equal(ctx.calls().length, 2, "复用那次没打上游");
  } finally { cleanup(ctx); }
});

test("源失败写缺口不填 0;没取全也写;榜上有板块但净额全缺时不算 available", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ fund: null, fund_err: "东财资金流页面打不开" });
    const r = await boardFlow(ctx, {}, sig());
    assert.equal(r.available, false);
    assert.ok(r.reason?.includes("缺口"));
    assert.ok(r.gaps.some((g) => g.includes("行业资金流今日榜没取到") && g.includes("东财资金流页面打不开")));
    assert.deepEqual([r.top_in, r.top_out, r.listed, r.board_count], [[], [], 0, null]);
    assert.ok(r.snapshot.fetched_at, "失败那次也记下取数时刻");

    ctx.setCfg({ fund: FUND, fund_partial: "上游共 496 个板块,应取 496 个,分页中途断了,只拿到 12 个" });
    const r2 = await boardFlow(ctx, { refresh: "1" }, sig());
    assert.ok(r2.available);
    assert.ok(r2.gaps.some((g) => g.includes("资金流今日榜没取全") && g.includes("只拿到 12 个")));

    ctx.setCfg({ fund: [{ code: "BK0499", name: "综合", main_pct: 0.3, change_pct: 0.7 }], fund_total: 1 });
    const r3 = await boardFlow(ctx, { refresh: "1" }, sig());
    assert.equal(r3.available, false);
    assert.equal(r3.listed, 0);
    assert.ok(r3.gaps.some((g) => g.includes("主力净额一条都没读到")));
  } finally { cleanup(ctx); }
});

test("主通道失败 → getbkzj 备源成功:榜照出、缺口照写主通道原因;备源标注在 source / note / timeliness 可见", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ fund: null, fund_err: "东财 clist 通道挂了", bkzj: BKZJ_FUND });
    const r = await boardFlow(ctx, {}, sig());
    assert.ok(r.available);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_board_fund_flow", "em_board_fund_flow_bkzj"], "主失败才打备源");
    assert.deepEqual(ctx.calls()[1]!.args, { days: "1" }, "备源只传注册表声明的 days(其余走端点默认)");
    assert.equal(r.listed, 6);
    assert.deepEqual(r.top_in.map((x) => x.name), ["半导体", "银行", "证券", "煤炭", "地产", "钢铁"], "流入榜按主力净额降序(备源 6 个都进前十)");
    assert.deepEqual(r.top_out.map((x) => x.name), ["钢铁", "地产", "煤炭", "证券", "银行", "半导体"], "流出榜按主力净额升序");
    // getbkzj 不给板块涨跌% 与净占比 → 留空,不填 0
    assert.equal(r.top_in[0]!.main_pct, null);
    assert.equal(r.top_in[0]!.change_pct, null);
    // 缺口照写主通道原因(备源成功,就不写备源缺口)
    assert.ok(r.gaps.some((g) => g.includes("行业资金流今日榜没取到") && g.includes("东财 clist 通道挂了")));
    assert.ok(!r.gaps.some((g) => g.includes("备源也没取到")));
    // 备源标注可见:source / note / timeliness 如实写经 getbkzj、口径与复用窗口收窄
    assert.ok(r.source.includes("经 getbkzj 备源") && r.source.includes("data.eastmoney.com/dataapi/bkzj"));
    assert.ok(r.note.includes("本次经 getbkzj 备源") && r.note.includes("不给板块涨跌% 与净占比") && r.note.includes("留空,不填 0"));
    assert.ok(r.timeliness.includes("收窄到 5 分钟") && r.timeliness.includes("300 秒"), "备源端点缓存 5 分钟 → 复用窗口收窄要写明");
    assert.ok(r.snapshot.fetched_at, "备源那次的取数时刻也写进快照");
  } finally { cleanup(ctx); }
});

test("两边都失败:缺口逐条写原因不填 0;三个声明维持主路径原文(不拿备源冒充)", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ fund: null, fund_err: "东财 clist 挂了", bkzj: null, bkzj_err: "getbkzj 也超时" });
    const r = await boardFlow(ctx, {}, sig());
    assert.equal(r.available, false);
    assert.deepEqual(ctx.calls().map((c) => c.ep), ["em_board_fund_flow", "em_board_fund_flow_bkzj"]);
    assert.equal(r.gaps.length, 2, "主 + 备各写一条");
    assert.ok(r.gaps.some((g) => g.includes("行业资金流今日榜没取到") && g.includes("东财 clist 挂了")));
    assert.ok(r.gaps.some((g) => g.includes("getbkzj 备源也没取到") && g.includes("getbkzj 也超时")));
    assert.deepEqual([r.top_in, r.top_out, r.listed, r.board_count], [[], [], 0, null]);
    assert.ok(r.source.includes("em_board_fund_flow") && !r.source.includes("getbkzj"), "都没成功:source 维持主路径原文");
    assert.ok(!r.note.includes("getbkzj"));
    assert.ok(!r.timeliness.includes("getbkzj"));
  } finally { cleanup(ctx); }
});
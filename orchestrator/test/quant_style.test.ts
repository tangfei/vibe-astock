// 风格检测视图(quant_style):假取数器只认 quant_style_snapshot 一个端点,信封按 cfg.json 给(协议同 fetch_endpoint.py)。
// 纪律:视图只规范化 extra.result、不自己算收益;取不到的写明原因不填 0;单风格失败不拖垮整页;
// note 口径 = 历史价格事实、不是信号、不荐股。登记断言在 quant/register.ts 登记后变绿。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register_tasks.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { STYLE_GAPS, STYLE_NOTE, quantStyle } from "../src/finance/quant/style.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const NOW = new Date("2026-10-10T08:00:00Z"); // 北京时间当天 16:00 → today = 2026-10-10
const TODAY = "2026-10-10";
const sig = () => new AbortController().signal;

// ── 假取数器:quant_style_snapshot 按 cfg.json 给信封;没有 style 配置 = 端点没取到(基准失败的真实形状)──
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env,code=0): print(json.dumps(env,ensure_ascii=False)); sys.exit(code)
if ep=='quant_style_snapshot':
  spec=cfg.get('style')
  if spec is None: done({'status':'failed','reason':cfg.get('style_reason') or '风格快照没取到','evidence':[]},3)
  res=spec.get('result')
  if res is None: done({'status':'ok','extra':{'date':cfg.get('date') or ''},'evidence':[]},0)
  evs=[]
  for r in (res.get('pool') or []):
    for w in (r.get('windows') or []):
      if r.get('available') and w.get('ret_pct') is not None:
        evs.append({'field':'ret_%s_w%d'%(r['code'],w['window']),'value':w['ret_pct'],'unit':'%','period':res['date']})
        if w.get('spread_pp') is not None:
          evs.append({'field':'spread_%s_w%d'%(r['code'],w['window']),'value':w['spread_pp'],'unit':'个百分点','period':res['date']})
  deg=spec.get('degraded')
  done({'status':'partial' if deg else 'ok','extra':{'date':res['date'],'result':res},'evidence':evs,**({'degraded':deg} if deg else {})},2 if deg else 0)
done({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},3)
`;

type StyleCtx = ServiceContext & { setCfg(c: unknown): void; calls(): { ep: string; args: Record<string, unknown> }[] };
function fakeCtx(tag: string): StyleCtx {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), `va-style-${tag}-`));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE);
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot, { recursive: true });
  return {
    repoRoot: repo, dataRoot, python: PY, node: process.execPath,
    setCfg: (c) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c)),
    calls: () => {
      try { return fs.readFileSync(path.join(repo, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { ep: string; args: Record<string, unknown> }); }
      catch { return []; }
    },
  };
}
const cleanup = (ctx: ServiceContext) => { closeAllStoresSync(); fs.rmSync(ctx.repoRoot, { recursive: true, force: true }); };

// ── 夹具:与 sources/quant_style.py 的 build_style_snapshot 同构(手算小世界:公共日 80,120 日窗口不够)──
const STYLE_RESULT = {
  date: "2026-10-09", settled: true, windows: [20, 60, 120],
  benchmark: { code: "sh000300", name: "沪深300" }, common_days: 80,
  pool: [
    { code: "sh000905", name: "中证500", available: true, reason: null, as_of: "2026-10-09",
      windows: [
        { window: 20, ret_pct: 10.0, spread_pp: 5.0, note: null },
        { window: 60, ret_pct: 2.0, spread_pp: -1.5, note: null },
        { window: 120, ret_pct: null, spread_pp: null, note: "日期对齐后公共交易日只有 80 个(窗口 120 需要 121 个)" },
      ] },
    { code: "sz399303", name: "国证2000", available: false, reason: "腾讯日 K 没取到", as_of: null,
      windows: [{ window: 20, ret_pct: null, spread_pp: null, note: "腾讯日 K 没取到" }] },
  ],
  source_url: "https://web.ifzq.gtimg.cn/app/Candle.html", calc_version: "0.6.0",
};
const styleCfg = (over: Record<string, unknown> = {}) => ({ style: { result: STYLE_RESULT }, ...over });

// ── 登记 ──
test("登记:风格检测视图已登记", () => {
  const vs = listViews();
  assert.ok(vs.some((v) => v.id === "quant_style" && v.label === "量化研究 · 风格检测"));
});

// ── 当下口径 ──
test("风格:发 date / 坏 refresh → bad_query,什么都不取(端点预注册参数里没有 date)", async () => {
  const ctx = fakeCtx("style-badq");
  try {
    ctx.setCfg({});
    const bad: Record<string, string>[] = [{ date: "2026-10-09" }, { refresh: "2" }, { date: TODAY, refresh: "1" }];
    for (const q of bad) {
      await assert.rejects(quantStyle(ctx, q, sig(), NOW), (e: unknown) => e instanceof ServiceError && e.code === "bad_query", JSON.stringify(q));
    }
    assert.equal(ctx.calls().length, 0);
  } finally { cleanup(ctx); }
});

test("风格:信封 result 规范化成三层钉死的 StyleResult;单风格失败只写那一行,不拖垮整页", async () => {
  const ctx = fakeCtx("style-ok");
  try {
    ctx.setCfg(styleCfg());
    const r = await quantStyle(ctx, {}, sig(), NOW);
    assert.equal(r.available, true);
    assert.equal(r.date, "2026-10-09");
    assert.equal(r.reason, null);
    assert.deepEqual(r.benchmark, { code: "sh000300", name: "沪深300" });
    assert.deepEqual(r.windows, [20, 60, 120]);
    assert.equal(r.common_days, 80);
    assert.equal(r.settled, true);
    assert.equal(r.rows.length, 2);

    const a = r.rows.find((x) => x.code === "sh000905")!;
    assert.equal(a.available, true);
    assert.equal(a.as_of, "2026-10-09");
    assert.deepEqual(a.windows[0], { window: 20, ret_pct: 10, spread_pp: 5, note: null });
    assert.equal(a.windows[2].ret_pct, null, "窗口不够留空,不硬算");
    assert.match(a.windows[2].note ?? "", /需要 121 个/, "留空照写原因");

    const b = r.rows.find((x) => x.code === "sz399303")!;
    assert.equal(b.available, false);
    assert.equal(b.reason, "腾讯日 K 没取到");

    // 缺口 / 口径 / 摘要
    assert.ok(r.gaps.includes(STYLE_GAPS[0]!), "价格维度缺口照列");
    assert.equal(r.note, STYLE_NOTE);
    assert.match(r.note, /不是信号/);
    assert.match(r.summary, /1\/2 个风格算出窗口收益\(基准 沪深300,窗口 20 \/ 60 \/ 120 交易日\)/);
    assert.match(r.summary, /中证500 20 日超额 \+5 个百分点/);
    assert.match(r.summary, /国证2000 20 日超额没算出/, "没算出的照实说,不拿 0 冒充");

    // 只取这一个端点、不发别的参数
    assert.deepEqual(ctx.calls(), [{ ep: "quant_style_snapshot", args: {} }]);
    // 不荐股:钉死的 note 与摘要不带买卖措辞
    assert.doesNotMatch(r.note + r.summary, /买入|卖出|目标价|推荐/);
  } finally { cleanup(ctx); }
});

test("风格:端点没取到(基准失败的真实形状)→ 整页没算出来,写原因;缺口照列", async () => {
  const ctx = fakeCtx("style-fail");
  try {
    ctx.setCfg({ style_reason: "基准(沪深300)日 K 没取到:腾讯日 K 空" });
    const r = await quantStyle(ctx, {}, sig(), NOW);
    assert.equal(r.available, false);
    assert.match(r.reason ?? "", /风格快照没取到\(基准\(沪深300\)日 K 没取到:腾讯日 K 空\)/);
    assert.equal(r.date, TODAY);
    assert.equal(r.settled, false);
    assert.deepEqual(r.rows, []);
    assert.ok(r.gaps.length >= STYLE_GAPS.length);
    assert.match(r.summary, /风格快照没取到/);
  } finally { cleanup(ctx); }
});

test("风格:信封 ok 但没 result / 池空 / 全没算出 —— 三种「没算出来」各写各的原因,不摆行不填 0", async () => {
  // ① 信封 ok 但没 result(计算型端点约定没对上)
  const c1 = fakeCtx("style-noresult");
  try {
    c1.setCfg({ style: { result: null }, date: "2026-10-09" });
    const r = await quantStyle(c1, {}, sig(), NOW);
    assert.equal(r.available, false);
    assert.match(r.reason ?? "", /信封里没 result/);
    assert.equal(r.date, "2026-10-09");
    assert.deepEqual(r.rows, []);
    assert.match(r.summary, /信封里没 result,风格收益没算出来/);
  } finally { cleanup(c1); }

  // ② 池一条行都没给
  const c2 = fakeCtx("style-nopool");
  try {
    c2.setCfg(styleCfg({ style: { result: { ...STYLE_RESULT, pool: [] } } }));
    const r = await quantStyle(c2, {}, sig(), NOW);
    assert.equal(r.available, false);
    assert.equal(r.reason, "风格池一条行都没给");
    assert.deepEqual(r.rows, []);
    assert.match(r.summary, /风格池一条行都没给/);
  } finally { cleanup(c2); }

  // ③ 池有行但全没算出:行照摆(各写原因),整页 available false
  const c3 = fakeCtx("style-alloff");
  try {
    const allOff = { ...STYLE_RESULT, pool: STYLE_RESULT.pool.map((row) =>
      row.available ? { ...row, available: false, reason: "腾讯日 K 502", as_of: null, windows: row.windows.map((w) => ({ ...w, ret_pct: null, spread_pp: null, note: "腾讯日 K 502" })) } : row) };
    c3.setCfg(styleCfg({ style: { result: allOff } }));
    const r = await quantStyle(c3, {}, sig(), NOW);
    assert.equal(r.available, false);
    assert.match(r.reason ?? "", /都没算出窗口收益/);
    assert.match(r.reason ?? "", /腾讯日 K 502/, "行级原因进整页 reason");
    assert.equal(r.rows.length, 2, "行照摆,各写各的原因");
    assert.ok(r.rows.every((x) => x.available === false));
  } finally { cleanup(c3); }
});

test("风格:settled=false 照实传(盘中口径);refresh=1 走现取", async () => {
  const ctx = fakeCtx("style-intraday");
  try {
    ctx.setCfg(styleCfg({ style: { result: { ...STYLE_RESULT, settled: false } } }));
    const r = await quantStyle(ctx, { refresh: "1" }, sig(), NOW);
    assert.equal(r.settled, false);
    assert.equal(r.available, true, "盘中照出数,时效由 settled 与 timeliness 说明");
    assert.equal(ctx.calls().length, 1);
  } finally { cleanup(ctx); }
});
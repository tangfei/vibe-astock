// 四度空间视图层:tpo_profile 视图(研究工具 · 四度空间)。
// 假取数器按端点给信封(协议同 fetch_endpoint.py);验证点:参数校验、信封 reshape、降级原因照抄、缓存 / refresh。
// 纪律:分布是事后事实不是信号;取不到的写明原因不填 0;盘中 settled=false 写明「数字还会变」。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { TPO_GAPS, TPO_GAPS_MULTI, isMultiPeriod, tpoPeriodLabel, tpoProfile, type TpoEndpointResult } from "../src/finance/tpo/profile.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { SNAPSHOT_SCHEMA, snapshotKey } from "../src/snapshot.ts";
import { listViews } from "../src/views.ts";
import { closeAllStoresSync } from "../src/persist/db.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const NOW = new Date("2026-10-10T08:00:00Z"); // 北京时间当天 16:00 → today = 2026-10-10
const sig = () => new AbortController().signal;
const ANCHOR = "2026-10-09"; // 分布的数据日(结果里端点自己认的那天)
type Call = { ep: string; sym: string; args: Record<string, unknown> };

// ── 假取数器:tpo_profile 一个端点,按 cfg.json 给信封 ──
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]; out=a[a.index('--out-dir')+1]
sym=a[a.index('--symbol')+1] if '--symbol' in a else ''
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'sym':sym,'args':args})+'\n')
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
def done(env,code=0): print(json.dumps(env,ensure_ascii=False)); sys.exit(code)
if ep=='tpo_profile':
  d=args.get('day') or ''
  spec=(cfg.get('tpo') or {}).get(d) if d else cfg.get('tpo_latest')
  if spec is None:
    done({'status':'failed','reason':'%s %s 不在腾讯分钟线窗口里:m5 分钟线只给最近 320 根'%(sym,d or '最新'),'evidence':[]},3)
  if spec.get('fail'): done({'status':'failed','reason':spec['fail'],'evidence':[]},3)
  r=spec['result']; det=(r.get('profile') or {}).get('details') or {}
  evs=spec.get('evidence')
  if evs is None:
    evs=[]
    if (det.get('poc') or {}).get('mid') is not None:
      evs.append({'field':'tpo_poc','value':det['poc']['mid'],'unit':r.get('unit'),'period':r.get('day')})
    evs.append({'field':'tpo_bars','value':r.get('bars'),'unit':'根','period':r.get('day')})
  if spec.get('unsettled'):
    done({'status':'partial','degraded':'这一天还没收盘:数字收盘前还会变,本次结果不缓存','extra':{'result':r},'evidence':evs},2)
  done({'status':'ok','extra':{'result':r},'evidence':evs})
done({'status':'failed','reason':'没认识的端点 '+ep,'evidence':[]},3)
`;

type TpoCtx = ServiceContext & {
  setCfg(c: unknown): void; calls(): Call[];
  seed(endpoint: string, symbol: string, args: Record<string, unknown>, envelope: Record<string, unknown>): void;
};
function fakeCtx(tag: string): TpoCtx {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), `va-tpo-${tag}-`));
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
    // 直接播种快照:cache 口径按「快照在时效上限内照用」验证,不必真跑两次取数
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

// ── 夹具:calc fixture A 的分布数字(桶宽 0.05、POC 10.225、VA 10.00~10.40、IB 9.80~10.60、44 字母)──
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const COUNTS = [1, 1, 1, 2, 3, 4, 5, 4, 5, 4, 4, 3, 2, 2, 1, 1, 1]; // 合计 44
const COL_TIMES = ["09:35", "09:40", "09:45", "09:50", "09:55", "10:00"]; // calc fixture A 的 6 根 m5
/** 方向读数夹具:四个条件两个满足、一个样本不足报空 —— 与 calc conditional_up_rate 的信封同构(details 已摊平) */
const DIRECTION = {
  status: "ok", reason: "", value: null, unit: "",
  conditions: [
    { key: "above_ma20", label: "收盘在 20 日均线上方", state: true, samples: 40, up_count: 24, up_rate: 0.6 },
    { key: "breakout_20", label: "收盘创前 20 日新高", state: false, samples: 12, up_count: null, up_rate: null },
    { key: "three_up", label: "连续三根收涨", state: true, samples: 31, up_count: 16, up_rate: 0.5161290322580645 },
    { key: "upper_third", label: "收盘在当日区间上三分之一", state: false, samples: 0, up_count: null, up_rate: null },
  ],
  lookback: 120, min_samples: 30, bars: 160, first_date: "2026-04-13", last_date: "2026-10-09",
};
function tpoResult(over: { pocMid?: number; vaVal?: number; vaVah?: number; settled?: boolean; day?: string; code?: string; unit?: string; period?: string; bars?: number } = {}): TpoEndpointResult {
  const rows = COUNTS.map((c, i) => ({
    idx: i, low: r3(9.8 + i * 0.05), high: r3(9.8 + (i + 1) * 0.05), mid: r3(9.8 + (i + 0.5) * 0.05),
    count: c, letters: Array.from({ length: c }, (_, k) => String.fromCharCode(65 + k)),
  }));
  const period = over.period ?? "m5";
  const bars = over.bars ?? 6;
  return {
    code: over.code ?? "sh000001", day: over.day ?? ANCHOR, period, unit: over.unit ?? "点", settled: over.settled ?? true, bars,
    window: { first: "2026-09-30", last: over.day ?? ANCHOR, bars: 288 },
    profile: {
      status: "ok", value: over.pocMid ?? 10.225, unit: "点", reason: null,
      details: {
        bars,
        day: { low: 9.8, high: 10.6, mid: 10.2, first_time: "09:35", last_time: "10:00" },
        bucket: 0.05, bucket_mode: "auto", base: 9.8,
        rows,
        columns: COL_TIMES.map((t, i) => ({ index: i, letter: String.fromCharCode(65 + i), time: t })),
        row_counts: COUNTS, total_letters: 44,
        poc: { idx: 8, low: 10.2, high: 10.25, mid: over.pocMid ?? 10.225, count: 5, letters: ["B", "C", "D", "E", "F"] },
        value_area: { lo_idx: 4, hi_idx: 11, val: over.vaVal ?? 10.0, vah: over.vaVah ?? 10.4, letters: 32, coverage: 32 / 44, target: 31 },
        ib: { minutes: 30, first_time: "09:30", bars, high: 10.6, low: 9.8, basis: isMultiPeriod(period) ? "first_bar" : "minutes" },
        hvn_rows: [5, 6, 7, 8, 9, 10], lvn_rows: [0, 1, 2, 14, 15, 16],
        gaps: [],
        params: { period, day: over.day ?? ANCHOR, bucket: "auto", max_rows: 26, va_pct: 0.7, ib_minutes: 30, hvn_factor: 1.5, lvn_factor: 0.5 },
      },
    },
    direction: DIRECTION, direction_error: null,
    source_url: "https://web.ifzq.gtimg.cn/appstock/app/kline/mkline?param=sh000001,m5,,,320",
    calc_version: "0.6.0",
  };
}

// ── 登记 ──
test("登记:tpo_profile 视图已登记", () => {
  const vs = listViews();
  assert.ok(vs.some((v) => v.id === "tpo_profile" && v.label === "四度空间"));
});

// ── 参数校验 ──
test("四度空间:坏 symbol / 坏 day / 未来日 / 坏 period / 坏 refresh → bad_query,什么都不取", async () => {
  const ctx = fakeCtx("tpo-badq");
  try {
    ctx.setCfg({});
    const bad: Record<string, string>[] = [
      { symbol: "bj920001" }, { symbol: "600000" }, { symbol: "sh00000x" },
      { day: "2026-13-40" }, { day: "20261009" }, { day: "2026-10-11" },
      { period: "m2" }, { period: "quarter" }, { period: "d1" }, { refresh: "2" },
    ];
    for (const q of bad) {
      await assert.rejects(tpoProfile(ctx, q, sig(), NOW), (e: unknown) => e instanceof ServiceError && e.code === "bad_query", JSON.stringify(q));
    }
    assert.equal(ctx.calls().length, 0);
  } finally { cleanup(ctx); }
});

// ── 正常路径 ──
test("四度空间:缺省 sh000001 / m5;reshape 出分布;summary 逐件报数;缺口 = 固定四条", async () => {
  const ctx = fakeCtx("tpo-ok");
  try {
    ctx.setCfg({ tpo_latest: { result: tpoResult() } });
    const r = await tpoProfile(ctx, {}, sig(), NOW);
    assert.ok(r.available);
    assert.equal(r.reason, null);
    assert.equal(r.symbol, "sh000001");
    assert.equal(r.day, ANCHOR, "数据日 = 端点认的那天");
    assert.equal(r.period, "m5");
    assert.equal(r.unit, "点");
    assert.equal(r.settled, true);
    assert.equal(r.bars, 6);
    assert.equal(r.generated_at, NOW.toISOString(), "生成时间 = 视图的 now");
    assert.deepEqual(r.window, { first: "2026-09-30", last: ANCHOR, bars: 288 });
    const d = r.profile!.details!;
    assert.equal(d.bucket, 0.05);
    assert.equal(d.rows.length, 17);
    assert.equal(d.poc.mid, 10.225);
    assert.equal(d.value_area.val, 10.0);
    assert.equal(d.value_area.vah, 10.4);
    assert.equal(d.ib.high, 10.6);
    assert.equal(d.total_letters, 44);
    assert.deepEqual(r.gaps, [...TPO_GAPS]);
    assert.equal(TPO_GAPS.length, 4);
    assert.ok(r.summary.includes("POC 10.225点"));
    assert.ok(r.summary.includes("价值区域 10 ~ 10.4点"));
    assert.ok(r.summary.includes("覆盖 72.7% 字母"));
    assert.ok(r.summary.includes("IB 9.8 ~ 10.6点"));
    assert.ok(r.summary.includes("网格 17 行 × 6 列"));
    assert.ok(r.summary.includes("当日已收完"));
    assert.ok(r.note.includes("不是信号"));
    assert.ok(r.note.includes("条件命中率"));
    assert.ok(r.timeliness.includes("320 根"));
    assert.ok(r.source.includes("tpo_profile"));
    // 方向读数:信封原样带出(条件 + 样本数),分钟档 IB 口径 = minutes
    assert.equal(r.direction?.status, "ok");
    assert.equal(r.direction?.conditions?.length, 4);
    assert.equal(r.direction?.conditions?.[0]?.samples, 40);
    assert.equal(r.direction_error, null);
    assert.equal(r.profile!.details!.ib.basis, "minutes");
    // 取数请求:代码原样传、档位进 args
    const calls = ctx.calls();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!, { ep: "tpo_profile", sym: "sh000001", args: { period: "m5" } });
  } finally { cleanup(ctx); }
});

test("四度空间:symbol 大小写归一;day 给了就进 args;个股单位照端点(元)", async () => {
  const ctx = fakeCtx("tpo-args");
  try {
    ctx.setCfg({ tpo: { [ANCHOR]: { result: tpoResult({ day: ANCHOR, code: "sz300308", unit: "元" }) } } });
    const r = await tpoProfile(ctx, { symbol: "SZ300308", day: ANCHOR, period: "m15" }, sig(), NOW);
    assert.ok(r.available);
    assert.equal(r.symbol, "sz300308");
    assert.equal(r.unit, "元");
    assert.equal(r.period, "m15");
    const calls = ctx.calls();
    assert.deepEqual(calls[0]!, { ep: "tpo_profile", sym: "sz300308", args: { period: "m15", day: ANCHOR } });
  } finally { cleanup(ctx); }
});

// ── 日 / 周 / 月档:跨期合成剖面 + 方向读数 ──
test("四度空间:日 / 周 / 月档合法;args 照传;summary / 时效 / 缺口 / 来源走跨期口径;方向读数原样带出", async () => {
  const ctx = fakeCtx("tpo-multi");
  try {
    assert.ok(isMultiPeriod("day") && isMultiPeriod("week") && isMultiPeriod("month"));
    assert.ok(!isMultiPeriod("m5") && !isMultiPeriod("m60"));
    assert.equal(tpoPeriodLabel("day"), "日 K");
    assert.equal(tpoPeriodLabel("week"), "周 K");
    assert.equal(tpoPeriodLabel("month"), "月 K");
    assert.equal(tpoPeriodLabel("m5"), "m5 分钟");
    ctx.setCfg({ tpo_latest: { result: tpoResult({ period: "day", bars: 640 }) } });
    const r = await tpoProfile(ctx, { period: "day" }, sig(), NOW);
    assert.ok(r.available);
    assert.equal(r.period, "day");
    assert.deepEqual(r.gaps, [...TPO_GAPS_MULTI]);
    assert.ok(r.timeliness.includes("640 根"));
    assert.ok(r.source.includes("conditional_up_rate"));
    // 跨期口径:IB = 首根 K 线高低;settled 说「末根」;档位叫「日 K」
    assert.ok(r.summary.includes("日 K"));
    assert.ok(r.summary.includes("IB(首根 K 线高低)"));
    assert.ok(r.summary.includes("末根已收完"));
    assert.equal(r.profile!.details!.ib.basis, "first_bar");
    // 方向读数:信封原样带出(条件 + 样本数 + 窗口),与档位无关
    assert.equal(r.direction?.status, "ok");
    assert.equal(r.direction?.conditions?.length, 4);
    assert.equal(r.direction?.min_samples, 30);
    assert.equal(r.direction_error, null);
    const calls = ctx.calls();
    assert.deepEqual(calls[0]!, { ep: "tpo_profile", sym: "sh000001", args: { period: "day" } });
  } finally { cleanup(ctx); }
});

test("四度空间:方向读数没取到 → direction_error 写明原因原样带出,分布读数照出", async () => {
  const ctx = fakeCtx("tpo-dirfail");
  try {
    const res = tpoResult();
    res.direction = null;
    res.direction_error = "日 K 线没取到(RuntimeError): 腾讯 K 线三个入口均不可用";
    ctx.setCfg({ tpo_latest: { result: res } });
    const r = await tpoProfile(ctx, {}, sig(), NOW);
    assert.ok(r.available, "方向读数是缺口,分布照出");
    assert.equal(r.direction, null);
    assert.ok(r.direction_error?.includes("日 K 线没取到"));
    assert.ok(r.summary.includes("POC 10.225点"));
  } finally { cleanup(ctx); }
});

// ── 降级:原因照抄,不拿 0 冒充 ──
test("四度空间:窗口外 / 取不到 → available false + 原因写明", async () => {
  const ctx = fakeCtx("tpo-fail");
  try {
    ctx.setCfg({ tpo_latest: null });
    const r = await tpoProfile(ctx, {}, sig(), NOW);
    assert.equal(r.available, false);
    assert.ok(r.reason?.includes("不在腾讯分钟线窗口里"));
    assert.equal(r.profile, null);
    assert.equal(r.bars, null);
    assert.ok(r.summary.includes("分布没取到"));
    // 信封 ok 但 profile 没算出来(calc not_meaningful → 映射层转 failed)
    ctx.setCfg({ tpo_latest: { fail: "四度空间没算出来:只有 1 根分钟 K 线,时间价格分布不成形" } });
    const r2 = await tpoProfile(ctx, { refresh: "1" }, sig(), NOW);
    assert.equal(r2.available, false);
    assert.ok(r2.reason?.includes("只有 1 根分钟 K 线"));
  } finally { cleanup(ctx); }
});

test("四度空间:盘中未收完 → partial 照出,settled=false + summary 写明「数字还会变」", async () => {
  const ctx = fakeCtx("tpo-intraday");
  try {
    ctx.setCfg({ tpo_latest: { result: tpoResult({ settled: false }), unsettled: true } });
    const r = await tpoProfile(ctx, {}, sig(), NOW);
    assert.ok(r.available, "partial 不算失败");
    assert.equal(r.settled, false);
    assert.ok(r.summary.includes("盘中,数字还会变"));
  } finally { cleanup(ctx); }
});

// ── 缓存与刷新 ──
test("四度空间:默认 prefer_cache(5 分钟时效)读上次快照;refresh=1 现取", async () => {
  const ctx = fakeCtx("tpo-cache");
  try {
    ctx.setCfg({ tpo_latest: { result: tpoResult() } });
    const r1 = await tpoProfile(ctx, {}, sig(), NOW);
    assert.equal(r1.profile!.details!.poc.mid, 10.225);
    // 换一份 cfg:不带 refresh → 读到 r1 写的快照(prefer_cache);refresh=1 → 现取到新值
    ctx.setCfg({ tpo_latest: { result: tpoResult({ pocMid: 10.35, vaVal: 10.1, vaVah: 10.5 }) } });
    ctx.calls(); // 触发读一次(不存在的日志 → [])
    const r2 = await tpoProfile(ctx, {}, sig(), NOW);
    assert.equal(r2.profile!.details!.poc.mid, 10.225, "prefer_cache 读 r1 的快照");
    const r3 = await tpoProfile(ctx, { refresh: "1" }, sig(), NOW);
    assert.equal(r3.profile!.details!.poc.mid, 10.35, "refresh=1 现取");
    const calls = ctx.calls().filter((c) => c.ep === "tpo_profile");
    assert.equal(calls.length, 2, "真取数只发生两次:r1 与 refresh;r2 读快照不取数");
    // 播种的旧快照超过时效上限 → 不用,现取
    const ctx2 = fakeCtx("tpo-stale");
    try {
      const key = snapshotKey("tpo_profile", "sh000001", { period: "m5" });
      const stale = { status: "ok", extra: { result: tpoResult({ pocMid: 9.99 }) }, evidence: [{ field: "tpo_poc", value: 9.99, unit: "点", period: ANCHOR }] };
      const dir = path.join(ctx2.dataRoot, "snapshots");
      fs.mkdirSync(dir, { recursive: true });
      const fetchedAt = new Date(Date.now() - 10 * 60_000).toISOString();
      fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ schema: SNAPSHOT_SCHEMA, key, endpoint: "tpo_profile", symbol: "sh000001", fetched_at: fetchedAt,
        payload: { envelope: stale, exit_code: 0, out_dir: "mcp/default", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: fetchedAt } }) + "\n");
      ctx2.setCfg({ tpo_latest: { result: tpoResult() } });
      const r4 = await tpoProfile(ctx2, {}, sig(), NOW);
      assert.equal(r4.profile!.details!.poc.mid, 10.225, "10 分钟前的快照超过 5 分钟时效 → 现取");
    } finally { cleanup(ctx2); }
  } finally { cleanup(ctx); }
});
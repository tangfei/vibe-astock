// 数据源状态(只读视图):注册表 + .local/health 最新一份完整报告 → 每端点状态。
// 纪律:缺报告 = 全「未验证」;坏报告记缺口并回退更早的完整报告;凭据只看 auth_env 是否配置(布尔),
// 响应永不带环境变量值 / stderr 原文 / 本机绝对路径;单样本报告 ≠ 全局健康(样本量与覆盖率必须可见)。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { capabilityOf, dataStatus, type DataStatusView } from "../src/finance/data_status.ts";
import type { ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function fakeCtx(): ServiceContext {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-datastatus-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  fs.mkdirSync(path.join(repo, ".local"), { recursive: true });
  return { repoRoot: repo, dataRoot: path.join(repo, ".local"), python: "python3", node: process.execPath };
}
const cleanup = (ctx: ServiceContext) => fs.rmSync(ctx.repoRoot, { recursive: true, force: true });

/** 往 .local/health/<name>/ 写一份报告;text 原样落盘(可以不是 JSON,用来造坏报告) */
function setReport(ctx: ServiceContext, name: string, text: string): void {
  const dir = path.join(ctx.repoRoot, ".local", "health", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "health_report.json"), text);
}
const report = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    generated_at: "2026-12-18T13:00:00", registry_version: "1.0.0", endpoints_total: 197,
    tested: 2, tally: { ok: 1, failed: 1 },
    results: [
      { id: "fetch_quote", status: "ok", exit: 0, seconds: 1.2, evidence: 5, error: "", degraded: "", symbol: "300308", layer: "1 行情", source: "tencent" },
      { id: "iwencai_search", status: "failed", exit: 3, seconds: 0.8, evidence: 0, error: "401 Unauthorized: check IWENCAI_API_KEY", degraded: "", symbol: "-", layer: "3 信号", source: "iwencai" },
    ],
    note: "健康检查结果只反映本机网络 / 该时刻源状态",
    ...over,
  });

test("视图已登记;没跑过健康检查 → 全端点未验证、checked_at 为 null、缺口写明", async () => {
  assert.ok(listViews().some((v) => v.id === "data_status"));
  const ctx = fakeCtx();
  try {
    const v = await dataStatus(ctx);
    assert.equal(v.checked_at, null);
    assert.ok(v.items.length > 100, "注册表里的端点全部列出");
    assert.ok(v.items.every((it) => it.probe_status === "unverified" && it.declared && it.checked_at === null));
    assert.ok(v.gaps.some((g) => g.includes("health.py") && g.includes("未验证")), "缺口解释没报告意味着什么");
    assert.match(v.sample_note, /0/);
  } finally { cleanup(ctx); }
});

test("坏报告记缺口并回退更早的完整报告;单样本报告不冒充全局健康", async () => {
  const ctx = fakeCtx();
  try {
    setReport(ctx, "20261218-120000", report());
    setReport(ctx, "20261219-090000", "{{{ 截断的 JSON");
    const v = await dataStatus(ctx);
    assert.equal(v.checked_at, "2026-12-18T13:00:00", "回退到能读懂的那份");
    assert.ok(v.gaps.some((g) => g.includes("20261219-090000") && g.includes("没读懂")), "坏报告的名字进缺口");
    const by = Object.fromEntries(v.items.map((it) => [it.endpoint, it]));
    assert.equal(by["fetch_quote"]!.probe_status, "ok");
    assert.equal(by["fetch_quote"]!.latency_ms, 1200);
    assert.equal(by["fetch_quote"]!.checked_at, "2026-12-18T13:00:00");

    // 单样本:只探了 1 个端点 → 覆盖率写进 sample_note 与缺口,其余端点保持未验证
    const ctx2 = fakeCtx();
    setReport(ctx2, "20261218-120000", report({
      tested: 1, tally: { ok: 1 },
      results: [{ id: "fetch_quote", status: "ok", exit: 0, seconds: 0.5, error: "", degraded: "", layer: "1 行情", source: "tencent" }],
    }));
    try {
      const v2 = await dataStatus(ctx2);
      assert.equal(v2.items.filter((it) => it.probe_status === "ok").length, 1);
      assert.ok(v2.items.filter((it) => it.probe_status === "unverified").length > 100, "没探到的不冒充健康");
      assert.match(v2.sample_note, /1\s*\/\s*198/, "样本量与注册表规模都可见");
      assert.ok(v2.sample_note.includes("部分覆盖"));
      assert.ok(v2.gaps.some((g) => g.includes("只探了") && g.includes("没探到 ≠ 健康")));
    } finally { cleanup(ctx2); }
  } finally { cleanup(ctx); }
});

test("凭据 readiness 只看 auth_env:不配 key 的端点为 true,配了的看环境是否设置,注册表外为 null", async () => {
  const ctx = fakeCtx();
  const saved = process.env.IWENCAI_API_KEY;
  try {
    delete process.env.IWENCAI_API_KEY;
    let v = await dataStatus(ctx);
    let by = Object.fromEntries(v.items.map((it) => [it.endpoint, it]));
    assert.equal(by["fetch_quote"]!.ready, true, "不需要凭据 → true");
    assert.equal(by["iwencai_search"]!.ready, false, "要凭据但没配 → false");

    process.env.IWENCAI_API_KEY = "sk-fake-key-for-test";
    v = await dataStatus(ctx);
    by = Object.fromEntries(v.items.map((it) => [it.endpoint, it]));
    assert.equal(by["iwencai_search"]!.ready, true, "配了 → true");
  } finally {
    if (saved === undefined) delete process.env.IWENCAI_API_KEY;
    else process.env.IWENCAI_API_KEY = saved;
    cleanup(ctx);
  }
});

test("secrets 不出现在响应里:环境变量值、stderr 原文、绝对路径都被分类或丢掉", async () => {
  const ctx = fakeCtx();
  try {
    setReport(ctx, "20261218-130000", JSON.stringify({
      generated_at: "2026-12-18T13:00:00", registry_version: "1.0.0", endpoints_total: 197, tested: 2,
      tally: { ok: 1, failed: 1 },
      results: [
        { id: "fetch_quote", status: "ok", exit: 0, seconds: 1.0, error: "", degraded: "", layer: "1 行情", source: "tencent" },
        { id: "iwencai_search", status: "crash", exit: 1, seconds: 2.0, error: "Traceback File \"C:\\Users\\tang\\secret.py\" line 3: IWENCAI_API_KEY=sk-fake-secret-999", degraded: "", layer: "3 信号", source: "iwencai" },
      ],
      note: "",
    }));
    const v: DataStatusView = await dataStatus(ctx);
    const dump = JSON.stringify(v);
    assert.ok(!dump.includes("sk-fake-secret-999"), "环境变量值不进响应");
    assert.ok(!dump.includes("secret.py") && !dump.includes("C:\\\\Users") && !dump.includes("C:"), "stderr 原文与绝对路径不进响应");
    const by = Object.fromEntries(v.items.map((it) => [it.endpoint, it]));
    assert.equal(by["iwencai_search"]!.probe_status, "crash");
    assert.ok(by["iwencai_search"]!.reason, "crash 有分类原因");
    assert.ok(!by["iwencai_search"]!.reason!.includes("sk-fake"));
    // 401 → 分类为凭据问题,不透传原文
    setReport(ctx, "20261218-140000", report());
    const v2 = await dataStatus(ctx);
    const it2 = v2.items.find((x) => x.endpoint === "iwencai_search")!;
    assert.equal(it2.probe_status, "failed");
    assert.ok(it2.reason!.includes("凭据"), "401 分类成凭据被拒,而不是透传 401 原文");
  } finally { cleanup(ctx); }
});

test("capability 分类是展示用的首版映射;报告里注册表外的端点照实列出(declared=false)", async () => {
  assert.equal(capabilityOf({ id: "fetch_quote", layer: "1 行情" }), "quote");
  assert.equal(capabilityOf({ id: "fetch_kline", layer: "G1 行情" }), "daily");
  assert.equal(capabilityOf({ id: "kline_daily", layer: "G2 K线" }), "daily");
  assert.equal(capabilityOf({ id: "x", layer: "G3 指标" }), "daily");
  assert.equal(capabilityOf({ id: "macro_calendar", layer: "15 数据日历" }), "calendar");
  assert.equal(capabilityOf({ id: "x", layer: "G4 财务" }), "financial");
  assert.equal(capabilityOf({ id: "x", layer: "G5 资金" }), "financial");
  assert.equal(capabilityOf({ id: "x", layer: "4 资金筹码" }), "financial");
  assert.equal(capabilityOf({ id: "cn_shortline_emotion", layer: "10 情绪" }), "shortline");
  assert.equal(capabilityOf({ id: "x", layer: "8 打板" }), "shortline");
  assert.equal(capabilityOf({ id: "cn_shortline_x", layer: "5 新闻" }), "shortline", "cn_shortline_* 前缀优先");
  assert.equal(capabilityOf({ id: "x", layer: "5 新闻" }), "other");
  assert.equal(capabilityOf({ id: "x" }), "other");

  const ctx = fakeCtx();
  try {
    setReport(ctx, "20261218-130000", report({
      results: [
        { id: "fetch_quote", status: "ok", exit: 0, seconds: 1.0, error: "", degraded: "", layer: "1 行情", source: "tencent" },
        { id: "ghost_endpoint", status: "failed", exit: 3, seconds: 0.4, error: "boom", degraded: "", layer: "?", source: "ghost" },
      ],
    }));
    const v = await dataStatus(ctx);
    const ghost = v.items.find((it) => it.endpoint === "ghost_endpoint");
    assert.ok(ghost, "报告里有、注册表里没有的端点也列出");
    assert.equal(ghost!.declared, false);
    assert.equal(ghost!.capability, "other");
    assert.equal(ghost!.ready, null, "注册表外 → 凭据 readiness 未知");
    assert.equal(ghost!.source, "ghost");
    assert.ok(v.items.every((it) => it.endpoint), "没有空端点名");
  } finally { cleanup(ctx); }
});

test("同一份报告多次读取结果一致,且不触发取数、不改写报告", async () => {
  const ctx = fakeCtx();
  try {
    setReport(ctx, "20261218-130000", report());
    const p = path.join(ctx.repoRoot, ".local", "health", "20261218-130000", "health_report.json");
    const before = fs.statSync(p).mtimeMs;
    const a = await dataStatus(ctx);
    const b = await dataStatus(ctx);
    assert.deepEqual(b, a, "纯读:两次结果一致");
    assert.equal(fs.statSync(p).mtimeMs, before, "报告没被改写");
  } finally { cleanup(ctx); }
});

test("真实注册表的日线、交易日历与财务能力按端点语义分类", async () => {
  const ctx = fakeCtx();
  try {
    const v = await dataStatus(ctx);
    for (const id of ["fetch_kline", "bs_kline_qfq", "tx_kline"])
      assert.equal(v.items.find((x) => x.endpoint === id)?.capability, "daily", id);
    assert.equal(v.items.find((x) => x.endpoint === "fetch_trade_calendar")?.capability, "calendar");
  } finally { cleanup(ctx); }
});

test("降级说明不透传 Bearer、URL 查询凭据或本机路径", async () => {
  const ctx = fakeCtx();
  try {
    for (const raw of ["Bearer synthetic-secret-123", "https://example.invalid/?key=synthetic-secret-123", "C:\\private\\secret.txt", "/home/private/secret.txt"]) {
      setReport(ctx, "20261218-130000", report({ results: [
        { id: "fetch_quote", status: "partial", degraded: raw, error: raw }
      ] }));
      const v = await dataStatus(ctx);
      const dump = JSON.stringify(v);
      assert.ok(!dump.includes("synthetic-secret-123") && !dump.includes("secret.txt"));
      assert.ok(v.items.find((x) => x.endpoint === "fetch_quote")?.degraded);
    }
  } finally { cleanup(ctx); }
});

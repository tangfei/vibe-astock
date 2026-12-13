/**
 * 内测用户与刷新账本(2026-12-12):
 * 口令只存哈希、撤销即失效、暴力尝试闸门、管理员 / 普通用户两级;HTTP 路由(verify / login / 用户管理 / 刷新记录,管理员门禁);
 * 刷新账本记账 —— fetchEndpoint / pageQuery 给了 actor 且显式刷新才记一行,谁刷的、刷了哪个、成没成。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { createApiServer } from "../src/api.ts";
import { detectPython } from "../src/init.ts";
import { currentPlugin } from "../src/plugin.ts";
import { fetchEndpoint, pageQuery, type ServiceContext } from "../src/service.ts";
import { closeStore } from "../src/persist/db.ts";
import { listRefreshLog, logRefresh, loginRateLimited, resetLoginWindow } from "../src/persist/access_users.ts";
import { registerView } from "../src/views.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const TOKEN = "t".repeat(32);
const MASTER = "M".repeat(43);

beforeEach(() => { resetLoginWindow(); });

function tmpCtx(withMasterEnv = true): { ctx: ServiceContext; cleanup(): Promise<void> } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "vra-access-"));
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot, { recursive: true });
  const prev = process.env.VRA_ACCESS_TOKEN;
  if (withMasterEnv) process.env.VRA_ACCESS_TOKEN = MASTER;
  const ctx: ServiceContext = { repoRoot: repo, dataRoot, python: PY, node: process.execPath };
  return {
    ctx,
    cleanup: async () => {
      if (withMasterEnv) { if (prev === undefined) delete process.env.VRA_ACCESS_TOKEN; else process.env.VRA_ACCESS_TOKEN = prev; }
      await closeStore(ctx).catch(() => {});
      fs.rmSync(repo, { recursive: true, force: true });
    },
  };
}

// ── 单元:口令哈希、撤销、闸门 ──







test("刷新账本:倒序、limit 收口;记不下不抛(账本坏了不拦取数)", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await logRefresh(ctx, "小明", "tx_quotes_batch", "ok");
  await logRefresh(ctx, "owner", "em_zt_pool", "failed");
  const rows = await listRefreshLog(ctx);
  assert.deepEqual(rows.map((r) => [r.actor, r.endpoint, r.outcome]), [["owner", "em_zt_pool", "failed"], ["小明", "tx_quotes_batch", "ok"]], "新的在前");
  const limited = await listRefreshLog(ctx, 1);
  assert.equal(limited.length, 1);
  assert.equal((await listRefreshLog(ctx, 99999)).length, 2, "limit 超过 1000 收口");
});

test("登录闸门:一分钟 20 次,超了拒;reset 后重新计数", () => {
  resetLoginWindow();
  for (let i = 0; i < 20; i++) assert.equal(loginRateLimited(), false, `第 ${i + 1} 次`);
  assert.equal(loginRateLimited(), true, "第 21 次拒");
  resetLoginWindow();
  assert.equal(loginRateLimited(), false);
});

// ── HTTP:verify / login / 用户管理 / 刷新记录 ──

async function withServer(ctx: ServiceContext, run: (base: string) => Promise<void>): Promise<void> {
  const server = createApiServer(ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await run(base); } finally { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); }
}

const auth = (headers: Record<string, string> = {}) => ({ "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, ...headers });







test("HTTP /access/me:无头直连 = owner/admin;门附头 = 名字与角色", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await withServer(ctx, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/access/me`, { headers: auth() })).json(), { actor: "owner", role: "admin", spaceId: "owner", legacy: true });
    const me = await fetch(`${base}/access/me`, { headers: auth({ "x-vra-actor": encodeURIComponent("小明"), "x-vra-role": "member" }) });
    assert.deepEqual(await me.json(), { actor: "owner", role: "admin", spaceId: "owner", legacy: true }, "显示头不能替代已验证身份");
  });
});

test("HTTP /access/refresh-log:管理员看得到账本;limit 收口", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await logRefresh(ctx, "小明", "tx_quotes_batch", "ok");
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/access/refresh-log`, { headers: auth() });
    assert.equal(r.status, 200);
    const rows = (await r.json() as { rows: { actor: string; endpoint: string; outcome: string }[] }).rows;
    assert.deepEqual(rows.map((x) => [x.actor, x.endpoint, x.outcome]), [["小明", "tx_quotes_batch", "ok"]]);
    const limited = await fetch(`${base}/access/refresh-log?limit=1`, { headers: auth() });
    assert.equal((await limited.json() as { rows: unknown[] }).rows.length, 1);
  });
});

// ── 刷新账本:service 层(actor + 显式刷新才记)──

/** 假取数器:任何端点都回固定信封;cfg.fail = true 时回 failed 信封且退出码 1 */
const FAKE_FETCH = `import json,os,sys
a=sys.argv; out=a[a.index('--out-dir')+1]
os.makedirs(os.path.join(out,'raw'),exist_ok=True)
cfg={}
if os.path.exists('cfg.json'):
    cfg=json.load(open('cfg.json'))
if cfg.get('fail'):
    print(json.dumps({'status':'failed','evidence':[]})); sys.exit(1)
print(json.dumps({'status':'ok','evidence':[{'field':'x','value':1,'period':'2026-12-12'}]})); sys.exit(0)
`;

function fakeRepo(): { ctx: ServiceContext; setCfg(c: Record<string, unknown>): void; cleanup(): Promise<void> } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "vra-acct-"));
  fs.mkdirSync(path.join(repo, "datasources"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE_FETCH);
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot, { recursive: true });
  const ctx: ServiceContext = { repoRoot: repo, dataRoot, python: PY, node: process.execPath };
  return {
    ctx,
    setCfg: (c) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c)),
    cleanup: async () => { await closeStore(ctx).catch(() => {}); fs.rmSync(repo, { recursive: true, force: true }); },
  };
}

test("fetchEndpoint:actor + 显式刷新才记一行;取到记 ok、信封 failed 或抛错记 failed;普通取数不记", async (t) => {
  const { ctx, setCfg, cleanup } = fakeRepo();
  t.after(cleanup);
  await fetchEndpoint(ctx, { endpoint: "em_stock_industry_map", refresh: true, actor: "小明" });
  let rows = await listRefreshLog(ctx);
  assert.deepEqual(rows.map((r) => [r.actor, r.endpoint, r.outcome]), [["小明", "em_stock_industry_map", "ok"]]);
  setCfg({ fail: true });
  const r = await fetchEndpoint(ctx, { endpoint: "em_stock_industry_map", refresh: true, actor: "小明" });
  assert.equal(r.exit_code, 1, "假取数器回 failed 信封时退出码 1");
  rows = await listRefreshLog(ctx);
  assert.equal(rows[0]!.outcome, "failed", "信封自报 failed → 账本记 failed");
  await assert.rejects(fetchEndpoint(ctx, { endpoint: "em_stock_industry_map", refresh: true, actor: "小明", session: "bad session!" }));
  rows = await listRefreshLog(ctx);
  assert.equal(rows[0]!.outcome, "failed", "抛错也记 failed");
  // 不给 actor(界面普通打开 / MCP / 编排器内部)或不刷新 → 不记
  const before = rows.length;
  await fetchEndpoint(ctx, { endpoint: "em_stock_industry_map" });
  await fetchEndpoint(ctx, { endpoint: "em_stock_industry_map", actor: "小明" });
  assert.equal((await listRefreshLog(ctx)).length, before, "不刷新 / 没给 actor 都不进账本");
});

test("pageQuery:显式刷新 + actor 记一行 page:<名字>;不认识的屏记 failed;块内取数不另记", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  const defs = currentPlugin().pageQueries ?? {};
  assert.ok(Object.keys(defs).length > 0, "垂类至少声明了一屏");
  const name = Object.entries(defs).find(([, d]) => !d.needsContext)?.[0] ?? Object.keys(defs)[0]!;
  const fakeFetch = async (): Promise<Awaited<ReturnType<typeof fetchEndpoint>>> => ({
    envelope: { status: "ok", evidence: [{ field: "x", value: 1, period: "2026-12-12" }] },
    exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: "2026-12-12T00:00:00Z",
  });
  await pageQuery(ctx, { query: name, refresh: true, actor: "小红" }, { fetch: fakeFetch });
  let rows = await listRefreshLog(ctx);
  assert.deepEqual(rows.map((r) => [r.actor, r.endpoint, r.outcome]), [["小红", `page:${name}`, "ok"]], "一屏一行,块内取数不另记");
  await assert.rejects(pageQuery(ctx, { query: "no_such_page", refresh: true, actor: "小红" }));
  rows = await listRefreshLog(ctx);
  assert.equal(rows[0]!.endpoint, "page:no_such_page");
  assert.equal(rows[0]!.outcome, "failed");
  // 不刷新 / 没给 actor → 不记
  await pageQuery(ctx, { query: name }, { fetch: fakeFetch });
  await pageQuery(ctx, { query: name, refresh: true }, { fetch: fakeFetch });
  assert.equal((await listRefreshLog(ctx)).length, 2);
});

// ── HTTP:路由把 actor 带上(刷新账本的最后一环)──

test("HTTP 路由:POST /fetch 与 GET /view?refresh=1 显式刷新 → 按 x-vra-actor 记账;不刷新不记", async (t) => {
  const { ctx, cleanup } = fakeRepo();
  t.after(cleanup);
  registerView({ id: "acctest", label: "账本测试视图", run: async () => ({ ok: true }) });
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/fetch`, { method: "POST", headers: auth({ "x-vra-actor": encodeURIComponent("小明") }), body: JSON.stringify({ endpoint: "em_stock_industry_map", refresh: true }) });
    assert.equal(r.status, 200);
    let rows = await listRefreshLog(ctx);
    assert.deepEqual(rows.map((x) => [x.actor, x.endpoint, x.outcome]), [["小明", "em_stock_industry_map", "ok"]]);
    // 同一端点不刷新 → 不记
    await fetch(`${base}/fetch`, { method: "POST", headers: auth({ "x-vra-actor": encodeURIComponent("小明") }), body: JSON.stringify({ endpoint: "em_stock_industry_map" }) });
    assert.equal((await listRefreshLog(ctx)).length, 1);
    // 视图刷新:一屏一行
    const v = await fetch(`${base}/view/acctest?refresh=1`, { headers: auth({ "x-vra-actor": encodeURIComponent("小红") }) });
    assert.equal(v.status, 200);
    rows = await listRefreshLog(ctx);
    assert.deepEqual(rows.map((x) => [x.actor, x.endpoint, x.outcome]), [["小红", "view:acctest", "ok"], ["小明", "em_stock_industry_map", "ok"]]);
    await fetch(`${base}/view/acctest`, { headers: auth({ "x-vra-actor": encodeURIComponent("小红") }) });
    assert.equal((await listRefreshLog(ctx)).length, 2, "视图不刷新不记");
  });
});

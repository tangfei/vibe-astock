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
import { isValidAccessToken } from "../src/access_token.ts";
import { ACCESS_COOKIE } from "../src/brand.ts";
import { detectPython } from "../src/init.ts";
import { currentPlugin } from "../src/plugin.ts";
import { fetchEndpoint, pageQuery, type ServiceContext } from "../src/service.ts";
import { closeStore } from "../src/persist/db.ts";
import { createBetaUser, listBetaUsers, listRefreshLog, logRefresh, loginRateLimited, resetLoginWindow, revokeBetaUser, setBetaUserRole, verifyAccessToken } from "../src/persist/access_users.ts";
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

test("邀请口令:明文只交还一次、库里不存明文;空名字拒;名字截到 40 字", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await assert.rejects(createBetaUser(ctx, "   "), /起个名字/);
  const { user, token } = await createBetaUser(ctx, `  ${"长".repeat(50)}  `);
  assert.equal(user.display_name, "长".repeat(40), "名字去首尾空格、截到 40 字");
  assert.ok(isValidAccessToken(token), "口令与访问口令同字符集同长度档");
  const users = await listBetaUsers(ctx);
  assert.equal(users.length, 1);
  assert.equal(users[0]!.id, user.id);
  assert.equal(users[0]!.revoked, false);
  assert.equal(users[0]!.last_seen_at, null, "没来过时 last_seen_at 是 null");
});

test("verifyAccessToken:主口令 = owner;邀请口令 = 名字并更新 last_seen;撤销 / 错口令不认", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  assert.deepEqual(await verifyAccessToken(ctx, MASTER), { ok: true, actor: "owner", role: "admin" });
  const { user, token } = await createBetaUser(ctx, "小明");
  assert.equal(user.role, "member", "默认普通用户");
  const v = await verifyAccessToken(ctx, token);
  assert.deepEqual(v, { ok: true, actor: "小明", role: "member" });
  const seen = (await listBetaUsers(ctx)).find((u) => u.id === user.id)!;
  assert.ok(seen.last_seen_at, "验通过时更新 last_seen_at");
  assert.deepEqual(await verifyAccessToken(ctx, "x".repeat(43)), { ok: false, actor: null, role: null });
  assert.deepEqual(await verifyAccessToken(ctx, ""), { ok: false, actor: null, role: null });
  assert.equal(await revokeBetaUser(ctx, user.id), true);
  assert.deepEqual(await verifyAccessToken(ctx, token), { ok: false, actor: null, role: null }, "撤销后立刻不认");
  assert.equal(await revokeBetaUser(ctx, "nope"), false, "撤销不存在的用户回 false");
  assert.equal((await listBetaUsers(ctx)).find((u) => u.id === user.id)!.revoked, true);
});

test("角色:建用户可指定 admin;提权 / 降权;名单带 role", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  const admin = await createBetaUser(ctx, "老张", "admin");
  assert.equal(admin.user.role, "admin");
  const member = await createBetaUser(ctx, "小明");
  assert.deepEqual((await listBetaUsers(ctx)).map((u) => [u.display_name, u.role]), [["老张", "admin"], ["小明", "member"]], "名单带角色,默认 member");
  assert.equal(await setBetaUserRole(ctx, member.user.id, "admin"), true);
  assert.equal((await verifyAccessToken(ctx, member.token)).role, "admin", "提权后验口令带 admin");
  assert.equal(await setBetaUserRole(ctx, member.user.id, "member"), true);
  assert.equal(await setBetaUserRole(ctx, "nope", "admin"), false, "不存在的用户改不动");
  assert.equal(await setBetaUserRole(ctx, member.user.id, "boss" as unknown as "admin"), false, "不认的角色拒");
});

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

test("HTTP /access/login:主口令 → Set-Cookie + owner;https 证据 → Secure;错口令 401;不合格口令 400", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/access/login`, { method: "POST", headers: auth(), body: JSON.stringify({ token: MASTER }) });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, actor: "owner", role: "admin" });
    const sc = String(r.headers.get("set-cookie"));
    assert.match(sc, new RegExp(`${ACCESS_COOKIE}=${MASTER}`));
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Lax/);
    assert.match(sc, /Max-Age=\d+/);
    assert.doesNotMatch(sc, /Secure/, "没有 https 证据时不加 Secure(明文 http 下加了浏览器反而不收)");
    const r2 = await fetch(`${base}/access/login`, { method: "POST", headers: auth({ "x-forwarded-proto": "https" }), body: JSON.stringify({ token: MASTER }) });
    assert.match(String(r2.headers.get("set-cookie")), /Secure/, "代理标了 https 就加 Secure");
    const bad = await fetch(`${base}/access/login`, { method: "POST", headers: auth(), body: JSON.stringify({ token: "x".repeat(43) }) });
    assert.equal(bad.status, 401);
    const junk = await fetch(`${base}/access/login`, { method: "POST", headers: auth(), body: JSON.stringify({ token: "short" }) });
    assert.equal(junk.status, 400, "不合格口令当场拒,不进哈希比对");
    const none = await fetch(`${base}/access/login`, { method: "POST", headers: auth(), body: JSON.stringify({}) });
    assert.equal(none.status, 400);
  });
});

test("HTTP /access/verify:门的服务器端调用 —— 主口令 owner、邀请口令名字、其余 401", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await withServer(ctx, async (base) => {
    const verify = async (token: string) => {
      const r = await fetch(`${base}/access/verify`, { method: "POST", headers: auth(), body: JSON.stringify({ token }) });
      return { status: r.status, body: await r.json() as { ok: boolean; actor: string | null; role: string | null } };
    };
    assert.deepEqual(await verify(MASTER), { status: 200, body: { ok: true, actor: "owner", role: "admin" } });
    const { token } = await createBetaUser(ctx, "小红");
    assert.deepEqual(await verify(token), { status: 200, body: { ok: true, actor: "小红", role: "member" } });
    assert.equal((await verify("x".repeat(43))).status, 401);
    assert.equal((await verify("nope")).status, 401);
  });
});

test("HTTP 用户管理:管理员建 / 列 / 撤 / 提权降权;普通用户(门附名字与 member)一律 403;无头直连按管理员", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await withServer(ctx, async (base) => {
    const created = await fetch(`${base}/access/users`, { method: "POST", headers: auth(), body: JSON.stringify({ display_name: "小明" }) });
    assert.equal(created.status, 200);
    const { user, token } = await created.json() as { user: { id: string; role: string }; token: string };
    assert.equal(user.role, "member", "建用户默认 member");
    assert.ok(isValidAccessToken(token));
    const listed = await fetch(`${base}/access/users`, { headers: auth() });
    assert.equal(listed.status, 200);
    const users = (await listed.json() as { users: { id: string }[] }).users;
    assert.deepEqual(users.map((u) => u.id), [user.id]);
    assert.doesNotMatch(JSON.stringify(users), /token/, "列表不回口令(库里也没有)");
    // 提权:普通用户 → admin,之后验口令带 admin
    const promoted = await fetch(`${base}/access/users/${user.id}/role`, { method: "POST", headers: auth(), body: JSON.stringify({ role: "admin" }) });
    assert.equal(promoted.status, 200);
    const vPromoted = await fetch(`${base}/access/verify`, { method: "POST", headers: auth(), body: JSON.stringify({ token }) });
    assert.deepEqual((await vPromoted.json() as { role: string }).role, "admin");
    // 降回来
    assert.equal((await fetch(`${base}/access/users/${user.id}/role`, { method: "POST", headers: auth(), body: JSON.stringify({ role: "member" }) })).status, 200);
    // 普通用户:门 / 代理附了名字与 member → 用户管理、提权与账本都拒
    const friend = { "x-vra-actor": encodeURIComponent("小明"), "x-vra-role": "member" };
    for (const [method, path, body] of [["GET", "/access/users", null], ["POST", "/access/users", { display_name: "x" }], ["POST", `/access/users/${user.id}/revoke`, null], ["POST", `/access/users/${user.id}/role`, { role: "admin" }], ["GET", "/access/refresh-log", null]] as const) {
      const r = await fetch(`${base}${path}`, { method, headers: auth(friend), ...(body !== null ? { body: JSON.stringify(body) } : {}) });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal((await r.json() as { error: string }).error, "admin_only");
    }
    // 建用户时指定角色;不认的角色拒
    const asAdmin = await fetch(`${base}/access/users`, { method: "POST", headers: auth(), body: JSON.stringify({ display_name: "老张", role: "admin" }) });
    assert.equal((await asAdmin.json() as { user: { role: string } }).user.role, "admin");
    const badRole = await fetch(`${base}/access/users`, { method: "POST", headers: auth(), body: JSON.stringify({ display_name: "x", role: "boss" }) });
    assert.equal(badRole.status, 400);
    const badName = await fetch(`${base}/access/users`, { method: "POST", headers: auth(), body: JSON.stringify({ display_name: "  " }) });
    assert.equal(badName.status, 400);
    const revoked = await fetch(`${base}/access/users/${user.id}/revoke`, { method: "POST", headers: auth() });
    assert.equal(revoked.status, 200);
    assert.equal((await fetch(`${base}/access/users/${user.id}/revoke`, { method: "POST", headers: auth() })).status, 200, "再撤一次:幂等,不报错");
    assert.equal((await fetch(`${base}/access/users/nope/revoke`, { method: "POST", headers: auth() })).status, 404);
    assert.equal((await fetch(`${base}/access/users/nope/role`, { method: "POST", headers: auth(), body: JSON.stringify({ role: "admin" }) })).status, 404);
    const verify = await fetch(`${base}/access/verify`, { method: "POST", headers: auth(), body: JSON.stringify({ token }) });
    assert.equal(verify.status, 401, "撤销后口令验不过");
  });
});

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

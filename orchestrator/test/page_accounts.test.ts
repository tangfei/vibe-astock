/**
 * 页面账户(2026-12-12):用户名 + 密码登录页面 ——
 * scrypt 哈希不落明文、acct.* cookie 签名含 created_at(撤销 = 删行 / 同名重建即失效)、
 * HTTP 路由(account-login、verify 的 acct.* 分支、管理员的名单 / 加账户 / 撤销、cookie 白名单、共用暴力闸门)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { createApiServer } from "../src/api.ts";
import { ACCOUNT_COOKIE_PREFIX, issueAccountCookieValue, parseAccountCookieValue, verifyAccountCookieValue } from "../src/account_cookie.ts";
import { ACCESS_COOKIE } from "../src/brand.ts";
import { detectPython } from "../src/init.ts";
import { closeAllStoresSync, closeStore } from "../src/persist/db.ts";
import { resetLoginWindow } from "../src/persist/access_users.ts";
import { checkPageAccountPassword, createPageAccount, hashPassword, listPageAccounts, resolveAccountCookie, revokePageAccount, touchLastLogin, verifyPassword } from "../src/persist/page_accounts.ts";
import type { ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const TOKEN = "t".repeat(32);
const MASTER = "M".repeat(43);

beforeEach(() => { resetLoginWindow(); });

function tmpCtx(): { ctx: ServiceContext; cleanup(): Promise<void> } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "vra-pageacct-"));
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(dataRoot, { recursive: true });
  const prev = process.env.VRA_ACCESS_TOKEN;
  process.env.VRA_ACCESS_TOKEN = MASTER;
  const ctx: ServiceContext = { repoRoot: repo, dataRoot, python: PY, node: process.execPath };
  return {
    ctx,
    cleanup: async () => {
      if (prev === undefined) delete process.env.VRA_ACCESS_TOKEN; else process.env.VRA_ACCESS_TOKEN = prev;
      await closeStore(ctx).catch(() => {});
      closeAllStoresSync(); // 🔴 Windows:库还握着 state.db 句柄时 rmSync 会 EBUSY,先关再删
      fs.rmSync(repo, { recursive: true, force: true });
    },
  };
}

// ── 单元:scrypt 哈希、acct.* cookie 的纯函数 ──

test("最近登录时间:没登录过是 null,touch 之后名单带合法 ISO 时间", async () => {
  const { ctx, cleanup } = tmpCtx();
  try {
    await createPageAccount(ctx, "login-time", "password123");
    const before = (await listPageAccounts(ctx)).find((a) => a.username === "login-time");
    assert.ok(before, "名单里有刚建的账户");
    assert.equal(before!.last_login_at ?? null, null, "没登录过: null,名单那一格写「无记录」不猜");
    await touchLastLogin(ctx, before!.id);
    const after = (await listPageAccounts(ctx)).find((a) => a.id === before!.id);
    assert.ok(after?.last_login_at && Number.isFinite(Date.parse(after.last_login_at)), "touch 之后是合法 ISO 时间");
  } finally { await cleanup(); }
});

test("密码哈希:scrypt 随机盐(盐在哈希串里);同一密码两次哈希不同;比对对错分明", () => {
  const h1 = hashPassword("password123");
  const h2 = hashPassword("password123");
  assert.match(h1, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/, "16 字节盐 + 64 字节哈希,都是 hex");
  assert.notEqual(h1, h2, "随机盐:同一密码两次哈希不同");
  assert.equal(verifyPassword("password123", h1), true);
  assert.equal(verifyPassword("password123", h2), true);
  assert.equal(verifyPassword("password124", h1), false);
  assert.equal(verifyPassword("password123", "garbage"), false, "坏的哈希串 → false");
});

test("acct.* cookie:格式 acct.<base64url(username)>.<hex hmac>;错密钥 / 错 created_at / 改签名都不过", () => {
  const KEY = "k".repeat(43);
  const WHEN = "2026-12-12T00:00:00.000Z";
  const value = issueAccountCookieValue(KEY, "alice", WHEN);
  assert.ok(value.startsWith(ACCOUNT_COOKIE_PREFIX));
  const parts = value.slice(ACCOUNT_COOKIE_PREFIX.length).split(".");
  assert.equal(parts.length, 3, "用户名、签名过期时间、签名三段");
  assert.equal(parts[0], Buffer.from("alice").toString("base64url"));
  assert.match(parts[2]!, /^[0-9a-f]{64}$/);
  assert.deepEqual(parseAccountCookieValue(value), { username: "alice", expiresAt: Number(parts[1]), mac: parts[2] });
  assert.equal(verifyAccountCookieValue(KEY, value, WHEN, Date.now() + 31 * 86400000), false, "服务器拒绝过期 cookie 重放");
  assert.equal(verifyAccountCookieValue(KEY, value, WHEN), true);
  assert.equal(verifyAccountCookieValue("j".repeat(43), value, WHEN), false, "密钥不对(换过主口令)");
  assert.equal(verifyAccountCookieValue(KEY, value, "2026-12-12T01:00:00.000Z"), false, "created_at 变了(同名重建)");
  const last = value[value.length - 1]!;
  assert.equal(verifyAccountCookieValue(KEY, value.slice(0, -1) + (last === "0" ? "1" : "0"), WHEN), false, "签名被改一个字符");
  assert.equal(parseAccountCookieValue("acct.a.b.c"), null, "段数不对");
  assert.equal(parseAccountCookieValue("something-else"), null, "没有 acct. 前缀");
  assert.equal(parseAccountCookieValue(`acct.YWxpY2U=${"0".repeat(64)}`), null, "非规范 base64url 编码");
  assert.equal(parseAccountCookieValue(issueAccountCookieValue(KEY, "a\nb", WHEN)), null, "用户名里藏换行");
});

// ── 单元:建账户、名单、登录检查、撤销与 cookie 解析 ──

test("建账户:用户名校验、密码长度、重复拒;名单不带哈希;登录检查对错分明", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await assert.rejects(createPageAccount(ctx, "ab cd", "password123"), /用户名/, "空格不在字符集里");
  await assert.rejects(createPageAccount(ctx, "a".repeat(41), "password123"), /用户名/, "超过 40 位");
  await assert.rejects(createPageAccount(ctx, "ok_name.1-2", "1234567"), /密码/, "密码至少 8 位");
  const alice = await createPageAccount(ctx, " alice ", "password123");
  assert.equal(alice.username, "alice", "首尾空格收掉");
  assert.equal(alice.role, "member", "默认普通用户");
  await assert.rejects(createPageAccount(ctx, "alice", "password456"), /已经存在/, "重复用户名拒");
  const bob = await createPageAccount(ctx, "bob", "password456", "admin");
  assert.ok(bob.id && alice.id && alice.created_at);
  const list = await listPageAccounts(ctx);
  assert.deepEqual(list.map((a) => [a.username, a.role]), [["alice", "member"], ["bob", "admin"]]);
  assert.doesNotMatch(JSON.stringify(list), /scrypt\$|password_hash/, "名单不带密码哈希");
  assert.equal((await checkPageAccountPassword(ctx, "alice", "password123"))?.username, "alice");
  assert.equal((await checkPageAccountPassword(ctx, " alice ", "password123"))?.username, "alice", "登录时用户名同样收首尾空格");
  assert.equal(await checkPageAccountPassword(ctx, "alice", "wrong"), null, "密码错");
  assert.equal(await checkPageAccountPassword(ctx, "nobody", "password123"), null, "用户名不存在(陪跑一遍 scrypt 再拒)");
});

test("撤销 = 删行:撤销后 / 同名重建后 acct.* cookie 不认;新签的 cookie 认", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  const alice = await createPageAccount(ctx, "alice", "password123");
  const cookieValue = issueAccountCookieValue(MASTER, "alice", alice.created_at);
  assert.equal((await resolveAccountCookie(ctx, cookieValue))?.username, "alice");
  assert.equal(await resolveAccountCookie(ctx, issueAccountCookieValue(MASTER, "ab cd", alice.created_at)), null, "坏字符集的用户名");
  assert.equal(await resolveAccountCookie(ctx, `acct.${Buffer.from("alice").toString("base64url")}.${"f".repeat(64)}`), null, "签名不对(行在但密钥 / 载荷对不上)");
  assert.equal(await resolveAccountCookie(ctx, "not-an-acct-cookie"), null);
  assert.equal(await revokePageAccount(ctx, alice.id), true);
  assert.equal(await revokePageAccount(ctx, alice.id), false, "再撤一次:行已经没了");
  assert.equal(await resolveAccountCookie(ctx, cookieValue), null, "撤销后 cookie 立刻不认");
  await new Promise((r) => setTimeout(r, 5));
  const again = await createPageAccount(ctx, "alice", "password123");
  assert.notEqual(again.created_at, alice.created_at);
  assert.equal(await resolveAccountCookie(ctx, cookieValue), null, "同名重建:created_at 变了,旧 cookie 的签名对不上新行");
  const fresh = issueAccountCookieValue(MASTER, "alice", again.created_at);
  assert.equal((await resolveAccountCookie(ctx, fresh))?.username, "alice", "新行新签的 cookie 认");
});

// ── HTTP:account-login / verify 的 acct.* 分支 / 管理员端点 / cookie 白名单 / 共用闸门 ──

async function withServer(ctx: ServiceContext, run: (base: string) => Promise<void>): Promise<void> {
  const server = createApiServer(ctx, { token: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await run(base); } finally { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); }
}

const auth = (headers: Record<string, string> = {}) => ({ "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, ...headers });

/** 只带 Cookie 的 GET(不带 Bearer):fetch 在部分实现里不让带 Cookie 头,用原始 http */
function getWithCookie(base: string, cookie: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(`${base}/runs`);
    const req = http.request({ host: url.hostname, port: url.port, path: url.pathname, method: "GET", headers: { Cookie: cookie } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("HTTP /access/account-login:对的用户名密码 → acct.* cookie;错密码 401;缺字段 400;https 证据 → Secure", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await createPageAccount(ctx, "alice", "password123", "admin");
  await withServer(ctx, async (base) => {
    const r = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "alice", password: "password123" }) });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, actor: "alice", role: "admin" });
    const sc = String(r.headers.get("set-cookie"));
    assert.match(sc, new RegExp(`^${ACCESS_COOKIE}=acct\\.[A-Za-z0-9_-]+\\.[0-9]{10,11}\\.[0-9a-f]{64};`), "cookie 值是 acct.* 格式");
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Lax/);
    assert.match(sc, /Max-Age=\d+/);
    assert.doesNotMatch(sc, /Secure/, "没有 https 证据时不加 Secure");
    const r2 = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth({ "x-forwarded-proto": "https" }), body: JSON.stringify({ username: "alice", password: "password123" }) });
    assert.match(String(r2.headers.get("set-cookie")), /Secure/, "代理标了 https 就加 Secure");
    const bad = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "alice", password: "wrong-password" }) });
    assert.equal(bad.status, 401);
    assert.equal((await bad.json() as { ok: boolean }).ok, false);
    const unknown = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "nobody", password: "password123" }) });
    assert.equal(unknown.status, 401, "用户名不存在与密码错同一个回答");
    const none = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({}) });
    assert.equal(none.status, 400);
    const half = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "alice" }) });
    assert.equal(half.status, 400, "只填用户名也拒");
  });
});

test("HTTP /access/verify:acct.* cookie → 用户名与角色;撤销 / 错密钥 / 垃圾 401;主口令照常", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  const alice = await createPageAccount(ctx, "alice", "password123");
  const cookieValue = issueAccountCookieValue(MASTER, "alice", alice.created_at);
  await withServer(ctx, async (base) => {
    const verify = async (token: string) => {
      const r = await fetch(`${base}/access/verify`, { method: "POST", headers: auth(), body: JSON.stringify({ token }) });
      return { status: r.status, body: await r.json() as { ok: boolean; actor?: string; role?: string } };
    };
    assert.equal((await verify(MASTER)).status, 401, "会话签名密钥不能用于登录");
    assert.deepEqual(await verify(cookieValue), { status: 200, body: { ok: true, actor: "alice", role: "member" } });
    assert.equal((await verify(issueAccountCookieValue("x".repeat(43), "alice", alice.created_at))).status, 401, "别的密钥签的");
    assert.equal((await verify("acct.b3Y")).status, 401, "格式不全的 acct.*");
    assert.equal((await verify(`acct.${Buffer.from("alice").toString("base64url")}.${"0".repeat(64)}`)).status, 401, "签名全零");
    await revokePageAccount(ctx, alice.id);
    assert.equal((await verify(cookieValue)).status, 401, "撤销后 401");
  });
});

test("HTTP /access/accounts 管理员端点:名单 / 加账户 / 撤销;member 一律 403;校验与重复", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await withServer(ctx, async (base) => {
    // 直连(没 x-vra-role 头)= 部署者 = 管理员
    const created = await fetch(`${base}/access/accounts`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "alice", password: "password123" }) });
    assert.equal(created.status, 200);
    const { account } = await created.json() as { account: { id: string; username: string; role: string } };
    assert.equal(account.role, "member", "建账户默认 member");
    assert.doesNotMatch(JSON.stringify(account), /scrypt\$|password_hash/, "响应不带密码哈希");
    const listed = await fetch(`${base}/access/accounts`, { headers: auth() });
    assert.equal(listed.status, 200);
    const listedBody = JSON.stringify(await listed.json());
    assert.match(listedBody, /"username":"alice"/);
    assert.doesNotMatch(listedBody, /scrypt\$|password/, "名单不带密码哈希");
    // 建账户时指定角色;不认的角色拒;重复用户名;坏用户名;短密码
    const carol = await fetch(`${base}/access/accounts`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "carol", password: "password456", role: "admin" }) });
    assert.equal((await carol.json() as { account: { role: string } }).account.role, "admin");
    const dup = await fetch(`${base}/access/accounts`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "alice", password: "password789" }) });
    assert.equal(dup.status, 400);
    assert.equal((await dup.json() as { error: string }).error, "duplicate_account");
    for (const [body, code] of [
      [{ username: "ab cd", password: "password123" }, "bad_username"],
      [{ username: "a".repeat(41), password: "password123" }, "bad_username"],
      [{ username: "dave", password: "1234567" }, "bad_password"],
      [{ username: "erin", password: "password123", role: "boss" }, "bad_role"],
    ] as const) {
      const r = await fetch(`${base}/access/accounts`, { method: "POST", headers: auth(), body: JSON.stringify(body) });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal((await r.json() as { error: string }).error, code);
    }
    // 普通用户(门附名字与 member):名单 / 加账户 / 撤销都拒
    const friend = { "x-vra-actor": encodeURIComponent("小明"), "x-vra-role": "member" };
    for (const [method, p, body] of [["GET", "/access/accounts", null], ["POST", "/access/accounts", { username: "x", password: "password123" }], ["POST", `/access/accounts/${account.id}/revoke`, null]] as const) {
      const r = await fetch(`${base}${p}`, { method, headers: auth(friend), ...(body !== null ? { body: JSON.stringify(body) } : {}) });
      assert.equal(r.status, 403, `${method} ${p}`);
      assert.equal((await r.json() as { error: string }).error, "admin_only");
    }
    // 撤销:删行;再撤一次 404;不存在的 id 404;撤销后登录不过
    assert.equal((await fetch(`${base}/access/accounts/${account.id}/revoke`, { method: "POST", headers: auth() })).status, 200);
    assert.equal((await fetch(`${base}/access/accounts/${account.id}/revoke`, { method: "POST", headers: auth() })).status, 404, "行已经删了");
    assert.equal((await fetch(`${base}/access/accounts/nope/revoke`, { method: "POST", headers: auth() })).status, 404);
    const relogin = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({ username: "alice", password: "password123" }) });
    assert.equal(relogin.status, 401, "撤销后登录不过");
  });
});

test("HTTP cookie 白名单:acct.* cookie 进只读 GET(不带 Bearer);垃圾 / 撤销 → 401", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  const alice = await createPageAccount(ctx, "alice", "password123");
  const cookieValue = issueAccountCookieValue(MASTER, "alice", alice.created_at);
  await withServer(ctx, async (base) => {
    const ok = await getWithCookie(base, `${ACCESS_COOKIE}=${cookieValue}`);
    assert.equal(ok.status, 200, "acct.* cookie 单独进只读白名单");
    assert.ok(Array.isArray(JSON.parse(ok.body)), "GET /runs 回数组");
    assert.equal((await getWithCookie(base, `${ACCESS_COOKIE}=acct.zm9v.bad`)).status, 401, "垃圾 acct.* 不认");
    assert.equal((await getWithCookie(base, `${ACCESS_COOKIE}=${issueAccountCookieValue(MASTER, "bob", alice.created_at)}`)).status, 401, "签名对得上但行不在");
    await revokePageAccount(ctx, alice.id);
    assert.equal((await getWithCookie(base, `${ACCESS_COOKIE}=${cookieValue}`)).status, 401, "撤销后不认");
  });
});

test("HTTP 共用闸门:/access/account-login 与 verify / login 同一窗口 —— 第 21 次 429", async (t) => {
  const { ctx, cleanup } = tmpCtx();
  t.after(cleanup);
  await withServer(ctx, async (base) => {
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({}) });
      assert.equal(r.status, 400, `第 ${i + 1} 次过闸(缺字段 → 400)`);
    }
    const over = await fetch(`${base}/access/account-login`, { method: "POST", headers: auth(), body: JSON.stringify({}) });
    assert.equal(over.status, 429, "第 21 次拒");
  });
});

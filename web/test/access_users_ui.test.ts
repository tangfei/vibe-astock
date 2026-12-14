import assert from "node:assert/strict";
import { test } from "node:test";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { withRenderer } from "./helpers/render.ts";

test("account management uses account routes, never invitation routes", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify({ ok: true, accounts: [], rows: [] }), { status: 200 }); }) as typeof fetch;
  try {
    await backend.accessAccounts(); await backend.accessAddAccount("fixture", "fixture-password");
    await backend.updateAccount("fixture-id", { disabled: true }); await backend.accessRevokeAccount("fixture-id");
    await backend.accessRefreshLog(); await backend.logout();
  } finally { globalThis.fetch = previous; }
  assert.deepEqual(calls.map((r) => r.url), ["/api/access/accounts", "/api/access/accounts", "/api/access/accounts/fixture-id/update", "/api/access/accounts/fixture-id/revoke", "/api/access/refresh-log?limit=50", "/api/access/logout"]);
  assert.equal(calls[1]!.init!.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[2]!.init!.body)), { disabled: true });
  for (const index of [3, 5]) assert.equal(new Headers(calls[index]!.init!.headers).get("Content-Type"), "application/json", "bodyless account actions must pass the JSON write guard");
});

test("user management renders accounts, roles, account actions and errors without invitation controls", async () => {
  await withRenderer(async (r) => {
    const { AccessUsersPanel } = await r.load("/src/verticals/finance/components/AccessUsers.tsx");
    const html = r.html(AccessUsersPanel, {
      me: { actor: "admin", role: "admin" }, loading: false, error: "示例错误", busy: false,
      accounts: [{ id: "a", username: "admin", role: "admin", created_at: "2026-12-13T00:00:00Z", last_login_at: "2026-12-14T09:30:00+08:00" }, { id: "b", username: "member", role: "member", disabled: true, created_at: "2026-12-13T00:00:00Z" }],
      rows: [{ id: "r", actor: "member", endpoint: "fixture", outcome: "ok", created_at: "2026-12-13T00:00:00Z" }],
      onAddAccount() {}, onUpdateAccount() {}, onRevokeAccount() {}, onRefresh() {},
    });
    for (const value of ["admin", "member", "管理员", "普通用户", "已停用", "恢复账户", "重置密码", "添加账户", "示例错误", "刷新账本"]) assert.ok(html.includes(value), value);
    // 最近登录一列:登录过的显示本地化时间,没记到的写「无记录」,不显示成 0 或空
    assert.ok(html.includes("最近登录"), "名单有「最近登录」一列");
    assert.ok(html.includes("无记录"), "没登录过 / 升级前登录的写「无记录」");
    const when = (v: string) => new Date(v).toLocaleString("zh-CN", { hour12: false });
    assert.ok(html.includes(when("2026-12-14T09:30:00+08:00")), "登录过的显示本地化时间");
    assert.doesNotMatch(html, /邀请|邀请码|口令登录|一次性口令/);
  });
});

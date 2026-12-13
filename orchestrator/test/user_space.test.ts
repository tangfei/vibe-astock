import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { createApiServer } from "../src/api.ts";
import { issueAccountCookieValue } from "../src/account_cookie.ts";
import { createPageAccount, findPageAccountByUsername, updatePageAccount, revokePageAccount, resolveAccountCookie, checkPageAccountPassword } from "../src/persist/page_accounts.ts";
import { loadSettings } from "../src/notify.ts";
import { closeAllStoresSync, openStore } from "../src/persist/db.ts";
import { userSpace } from "../src/user_space.ts";
import { privateStoreSchema } from "../src/data_scope.ts";
import type { ServiceContext } from "../src/service.ts";
import { assertResearchCapacity, reserveResearch, updateResearchControl, bindResearchPid } from "../src/research_control.ts";

async function verifySpaces() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-spaces-"));
  const previous = process.env.VRA_ACCESS_TOKEN;
  const master = "test-master-".repeat(4);
  process.env.VRA_ACCESS_TOKEN = master;
  const ctx: ServiceContext = { repoRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), dataRoot: root, node: process.execPath, python: "python" };
  const server = createApiServer(ctx, { token: "test-api-".repeat(4) });
  const createdIds: string[] = [];
  try {
    const admin = await createPageAccount(ctx, "admin", "fixture-password", "admin");
    createdIds.push(admin.id);
    const alice = await createPageAccount(ctx, "alice", "fixture-password");
    createdIds.push(alice.id);
    const bob = await createPageAccount(ctx, "bob", "fixture-password");
    createdIds.push(bob.id);
    const legacyOwner = await createPageAccount(ctx, "legacy_owner", "fixture-password");
    createdIds.push(legacyOwner.id);
    await (await openStore(ctx)).run("UPDATE page_accounts SET username = ? WHERE id = ?", ["owner", legacyOwner.id]);
    const ownerSpace = await userSpace(ctx, "owner");
    assert.equal(ownerSpace.identity.role, "member", "an old account named owner must not inherit installation authority");
    assert.notEqual(ownerSpace.ctx.dataRoot, root);
    const aliceSpace = await userSpace(ctx, "alice");
    assert.notEqual(aliceSpace.ctx.dataRoot, root);
    assert.equal((await userSpace(ctx, "admin")).ctx.dataRoot, root);
    assert.notEqual(privateStoreSchema(aliceSpace.ctx.dataRoot), privateStoreSchema((await userSpace(ctx, "bob")).ctx.dataRoot));
    assert.equal(privateStoreSchema(aliceSpace.ctx.dataRoot), privateStoreSchema(path.join(os.tmpdir(), "different-installation", "users", alice.id)), "moving an installation preserves the same PG schema");
    assert.equal(privateStoreSchema(root), null);
    const bobSpace = await userSpace(ctx, "bob");
    const aliceStore = await openStore(aliceSpace.ctx);
    const bobStore = await openStore(bobSpace.ctx);
    await aliceStore.set("fixture-space", "alice"); await bobStore.set("fixture-space", "bob");
    assert.equal(await aliceStore.get("fixture-space"), "alice");
    assert.equal(await bobStore.get("fixture-space"), "bob");
    assert.equal(await (await openStore(ctx)).get("fixture-space"), null);
    if (process.env.VRA_PG_URL) assert.equal(await (await openStore({ dataRoot: path.join(os.tmpdir(), "moved-fixture", "users", alice.id) })).get("fixture-space"), "alice");
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    const call = async (user: typeof alice, url: string, body?: unknown, extras: Record<string, string> = {}) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${url}`, { method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${"test-api-".repeat(4)}`, "Content-Type": "application/json", "x-vra-remote": "1", "x-vra-access-cookie": issueAccountCookieValue(master, user.username, "session_stamp" in user ? String(user.session_stamp) : user.created_at), ...extras }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const saved = await call(alice, "/ledger/note", { title: "Alice private research", body: "Independent evidence", category: "highlight" });
    assert.equal(saved.status, 200);
    const id = saved.body.record?.id ?? saved.body.id;
    assert.ok(id, JSON.stringify(saved.body));
    assert.equal(JSON.stringify((await call(bob, "/ledger")).body).includes("Alice private research"), false);
    assert.equal(JSON.stringify((await call(admin, "/ledger")).body).includes("Alice private research"), false);
    assert.equal((await call(alice, "/access/accounts")).status, 403);
    assert.equal((await call(alice, "/ledger", undefined, { "x-vra-space-id": bob.id })).status, 409);
    assert.equal((await call(alice, "/sharing", { kind: "trade", id: "anything", audience: ["*"] })).status, 403);
    const shared = await call(alice, "/sharing", { kind: "note", id, audience: [bob.id] });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.equal((await call(bob, "/sharing")).body.items.length, 1);
    assert.equal((await call(admin, "/sharing")).body.items.length, 0);
    assert.equal((await call(bob, `/sharing/${shared.body.item.id}/revoke`, {})).status, 403);
    assert.equal((await call(alice, `/sharing/${shared.body.item.id}/revoke`, {})).status, 200);
    assert.equal((await call(bob, "/sharing")).body.items.length, 0);
    await updatePageAccount(ctx, alice.id, { role: "admin" });
    assert.equal((await findPageAccountByUsername(ctx, "alice"))!.created_at, alice.created_at, "session revocation preserves the actual account creation date");
    assert.equal((await userSpace(ctx, "alice")).ctx.dataRoot, aliceSpace.ctx.dataRoot);
    assert.equal((await call(alice, "/ledger")).status, 401, "role change invalidates old cookie immediately");
    const refreshedAdmin = (await checkPageAccountPassword(ctx, "alice", "fixture-password"))!;
    assert.equal((await call(refreshedAdmin, "/notify/settings", { cooldown_min: 123 })).status, 200);
    assert.equal(loadSettings(root).cooldown_min, 123, "all administrators configure the installation scheduler");
    assert.notEqual(loadSettings(aliceSpace.ctx.dataRoot).cooldown_min, 123);
    const renewed = (await findPageAccountByUsername(ctx, "alice"))!;
    await updatePageAccount(ctx, alice.id, { disabled: true });
    assert.equal(await resolveAccountCookie(ctx, issueAccountCookieValue(master, renewed.username, renewed.created_at)), null);
    await assert.rejects(updatePageAccount(ctx, admin.id, { disabled: true }), /最后一位/);
    await assert.rejects(revokePageAccount(ctx, admin.id), /最后一位/);
    await revokePageAccount(ctx, bob.id);
    const replacement = await createPageAccount(ctx, "bob", "fixture-password");
    createdIds.push(replacement.id);
    assert.notEqual(replacement.id, bob.id);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (process.env.VRA_PG_URL && createdIds.length) {
      const store = await openStore(ctx);
      for (const id of createdIds) {
        await store.run("DELETE FROM shared_items WHERE owner_id = ?", [id]);
        await store.run("DELETE FROM settings WHERE key = 'system.legacy-account' AND value = ?", [id]);
        await store.run("DELETE FROM page_accounts WHERE id = ?", [id]);
        await store.run(`DROP SCHEMA IF EXISTS user_${id} CASCADE`);
      }
    }
    closeAllStoresSync();
    fs.rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.VRA_ACCESS_TOKEN; else process.env.VRA_ACCESS_TOKEN = previous;
  }
}

test("SQLite: stable spaces isolate content, sharing ACL, roles, browser identity and old sessions", verifySpaces);
test("durable detached research limits cover private roots and completion releases capacity", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-capacity-"));
  const a = path.join(root, "users", "a".repeat(16));
  const b = path.join(root, "users", "b".repeat(16));
  try {
    const add = (space: string, id: string) => { const record = reserveResearch(space, id); bindResearchPid(space, id, record.token, process.pid); return record; };
    const first = add(a, "first"); add(a, "second");
    assert.throws(() => assertResearchCapacity(a), /上限/);
    add(b, "third"); add(root, "fourth");
    assert.throws(() => assertResearchCapacity(b), /上限/);
    updateResearchControl(a, "first", first.token, "complete");
    assert.doesNotThrow(() => assertResearchCapacity(a));
    const legacy = reserveResearch(a, "legacy");
    updateResearchControl(a, "legacy", legacy.token, "running");
    const oldTime = new Date(Date.now() - 120000);
    fs.utimesSync(path.join(a, "research-control", "legacy", "owner.json"), oldTime, oldTime);
    assert.doesNotThrow(() => assertResearchCapacity(a), "unidentifiable pre-upgrade crashed processes cannot permanently occupy a slot");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("PostgreSQL: private schemas enforce the same ownership and sharing contract", { skip: !process.env.VRA_PG_TEST_URL }, async () => {
  const previous = process.env.VRA_PG_URL;
  process.env.VRA_PG_URL = process.env.VRA_PG_TEST_URL;
  try { await verifySpaces(); }
  finally { if (previous === undefined) delete process.env.VRA_PG_URL; else process.env.VRA_PG_URL = previous; }
});

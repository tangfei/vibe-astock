import assert from "node:assert/strict";
import { test } from "node:test";
import { scopedStorage } from "../src/core/userStorage.ts";
import { withRenderer } from "./helpers/render.ts";

test("browser storage separates accounts and legacy data belongs only to original owner", () => {
  const map = new Map<string, string>([["vr-chat", "old owner conversation"]]);
  const raw = { get length() { return map.size; }, key: (i: number) => [...map.keys()][i] ?? null, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); }, clear: () => map.clear() } as Storage;
  const a = scopedStorage(raw, "alice"), b = scopedStorage(raw, "bob"), owner = scopedStorage(raw, "admin", true);
  assert.equal(a.getItem("vr-chat"), null);
  assert.equal(owner.getItem("vr-chat"), "old owner conversation");
  a.setItem("vr-llm", "alice config");
  assert.equal(b.getItem("vr-llm"), null);
  b.setItem("vr-llm", "bob config");
  a.clear(); assert.equal(b.getItem("vr-llm"), "bob config");
  assert.equal(b.length, 1); assert.equal(b.key(0), "vr-llm");
});

test("shared space renders author, scope, read-only status and revocation rights", async () => {
  await withRenderer(async (r) => {
    const { SharedItems } = await r.load("/src/verticals/finance/pages/SharedSpace.tsx");
    const item = { id: "fixture", owner_id: "alice", owner_name: "Alice", title: "Industry observations", body: "Evidence-backed research", audience: ["bob"], created_at: "2026-12-13T00:00:00Z" };
    const html = r.html(SharedItems, { items: [item], me: { actor: "bob", role: "member", spaceId: "bob" }, onRevoke() {} });
    assert.match(html, /Industry observations/); assert.match(html, /Alice/); assert.match(html, /指定用户可见/); assert.match(html, /只读快照/); assert.doesNotMatch(html, /撤回共享/);
    const own = r.html(SharedItems, { items: [item], me: { actor: "Alice", role: "member", spaceId: "alice" }, onRevoke() {} });
    assert.match(own, /撤回共享/);
  });
});

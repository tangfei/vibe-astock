import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import "../src/finance/register.ts";
import { ledgerList, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { watchWorkspace, watchWorkspaceAct } from "../src/finance/watch_workspace.ts";

test("watch groups are private, moving preserves details, deleting keeps the stocks", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-watch-groups-"));
  const ctx = (user: string): ServiceContext => ({ repoRoot: root, dataRoot: path.join(root, user), python: "python", node: process.execPath });
  const a = ctx("a"), b = ctx("b");
  const act = (action: string, fields: Record<string, unknown> = {}) => watchWorkspaceAct(a, { action, ...fields });
  try {
    const old = ledgerUpsert(a, { kind: "watch", record: { symbol: "000543", tag: "电力", note: "保留这条笔记" } });
    assert.deepEqual((await watchWorkspace(a)).rows, [{ symbol: "000543", groupId: "tag:电力" }]);
    await act("create_group", { name: "红利观察" });
    const groupId = (await watchWorkspace(a)).groups.find((g) => g.name === "红利观察")!.id;
    assert.deepEqual(await watchWorkspace(b), { groups: [], rows: [] });
    await assert.rejects(watchWorkspaceAct(b, { action: "add", symbol: "000543", groupId }), /分组已不存在/);
    await assert.rejects(act("create_group", { name: "红利观察" }), /已存在同名分组/);
    await act("move", { symbol: "000543", groupId });
    await act("fill_name", { id: old.id, name: "皖能电力" });
    await act("add", { symbol: "000543", groupId: null });
    await act("add", { symbol: "000600", name: "建投能源", groupId });
    await act("rename_group", { groupId, name: "红利复核" });
    assert.deepEqual((await watchWorkspace(a)).rows, ["000543", "000600"].map((symbol) => ({ symbol, groupId })));
    assert.equal((await watchWorkspace(a)).groups[0]?.name, "红利复核");
    assert.equal(ledgerList(a, "watch").watch?.[0]?.note, "保留这条笔记");
    assert.equal(ledgerList(a, "watch").watch?.[0]?.name, "皖能电力");
    await act("delete_group", { groupId });
    assert.deepEqual((await watchWorkspace(a)).rows, ["000543", "000600"].map((symbol) => ({ symbol, groupId: null })));
    assert.deepEqual((await watchWorkspace(a)).groups, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

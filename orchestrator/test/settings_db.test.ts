import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { allSettings, closeStore, getSetting, MIGRATIONS, openStore, setSetting } from "../src/persist/db.ts";

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vra-persist-"));

/** 直接开 state.db 看迁移记录(门面故意不暴露底层连接,测试自己拿) */
function sqliteRows(root: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(path.join(root, "state.db"));
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

test("SQLite 后端:迁移每个版本只应用一次、schema_migrations 留记录、重开库幂等", async () => {
  const root = tmpRoot();
  await openStore({ dataRoot: root });
  const applied = sqliteRows(root, "SELECT version FROM schema_migrations ORDER BY version");
  assert.deepEqual(applied.map((r) => r.version), MIGRATIONS.map((m) => m.version), "版本逐条登记");

  await setSetting({ dataRoot: root }, "theme.id", "xuanzhi");
  await closeStore({ dataRoot: root });
  await openStore({ dataRoot: root }); // 重开:已应用的版本不重插,数据还在
  assert.equal(await getSetting({ dataRoot: root }, "theme.id"), "xuanzhi");
  assert.equal(sqliteRows(root, "SELECT version FROM schema_migrations").length, MIGRATIONS.length, "重开不重复插版本");
  await closeStore({ dataRoot: root });
});

test("SQLite 后端:settings 写覆盖、缺键回 null、allSettings 给全量", async () => {
  const root = tmpRoot();
  assert.equal(await getSetting({ dataRoot: root }, "theme.id"), null, "没设过的键是 null 不是空串");
  await setSetting({ dataRoot: root }, "theme.id", "moye");
  await setSetting({ dataRoot: root }, "theme.id", "qingci");
  assert.equal(await getSetting({ dataRoot: root }, "theme.id"), "qingci", "同键覆盖");
  await setSetting({ dataRoot: root }, "other.key", "v");
  assert.deepEqual(await allSettings({ dataRoot: root }), { "theme.id": "qingci", "other.key": "v" });
  await closeStore({ dataRoot: root });
});

// PG 后端要一台真库:设了 VRA_PG_TEST_URL 才跑(本地 docker run postgres:17-alpine 即可;
// 不设时这两条登记不出现,CI 与没装 pg 的机器照常绿)。
const pgTestUrl = process.env.VRA_PG_TEST_URL?.trim();
if (pgTestUrl) {
  test("PG 后端:同一套迁移契约 —— 打开跑迁移、重开幂等", async (t) => {
    const prev = process.env.VRA_PG_URL;
    process.env.VRA_PG_URL = pgTestUrl;
    t.after(() => { if (prev === undefined) delete process.env.VRA_PG_URL; else process.env.VRA_PG_URL = prev; });
    const root = tmpRoot(); // pg 后端不读 dataRoot,ctx 形状要它
    await openStore({ dataRoot: root });
    await closeStore({ dataRoot: root });
    await openStore({ dataRoot: root }); // 重开:schema_migrations 不重复插版本(坏了这里会炸)
    await closeStore({ dataRoot: root });
  });

  test("PG 后端:settings 写覆盖、缺键回 null、allSettings 给全量", async (t) => {
    const prev = process.env.VRA_PG_URL;
    process.env.VRA_PG_URL = pgTestUrl;
    t.after(() => { if (prev === undefined) delete process.env.VRA_PG_URL; else process.env.VRA_PG_URL = prev; });
    const root = tmpRoot();
    const tag = `pgtest-${Date.now()}`; // 每次跑用新键:共享库里的旧行不干扰断言
    assert.equal(await getSetting({ dataRoot: root }, `${tag}.theme`), null, "没设过的键是 null 不是空串");
    await setSetting({ dataRoot: root }, `${tag}.theme`, "moye");
    await setSetting({ dataRoot: root }, `${tag}.theme`, "qingci");
    assert.equal(await getSetting({ dataRoot: root }, `${tag}.theme`), "qingci", "同键覆盖");
    await setSetting({ dataRoot: root }, `${tag}.other`, "v");
    const all = await allSettings({ dataRoot: root });
    assert.equal(all[`${tag}.theme`], "qingci");
    assert.equal(all[`${tag}.other`], "v");
    await closeStore({ dataRoot: root });
    await openStore({ dataRoot: root });
    assert.equal(await getSetting({ dataRoot: root }, `${tag}.theme`), "qingci", "重开数据还在");
    await closeStore({ dataRoot: root });
  });
}
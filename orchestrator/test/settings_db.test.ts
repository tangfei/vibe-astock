import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { allSettings, closeDb, getSetting, MIGRATIONS, openDb, setSetting } from "../src/persist/db.ts";

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vra-persist-"));

test("迁移:每个版本只应用一次、schema_migrations 留记录、重开库幂等", () => {
  const root = tmpRoot();
  openDb(root);
  const applied = openDb(root).prepare("SELECT version FROM schema_migrations ORDER BY version").all() as { version: number }[];
  assert.deepEqual(applied.map((r) => r.version), MIGRATIONS.map((m) => m.version), "版本逐条登记");

  setSetting({ dataRoot: root }, "theme.id", "xuanzhi");
  closeDb(root);
  openDb(root); // 重开:已应用的版本不重插,数据还在
  assert.equal(getSetting({ dataRoot: root }, "theme.id"), "xuanzhi");
  const again = openDb(root).prepare("SELECT version FROM schema_migrations").all() as { version: number }[];
  assert.equal(again.length, MIGRATIONS.length, "重开不重复插版本");
  closeDb(root);
});

test("settings:写覆盖、缺键回 null、allSettings 给全量", () => {
  const root = tmpRoot();
  assert.equal(getSetting({ dataRoot: root }, "theme.id"), null, "没设过的键是 null 不是空串");
  setSetting({ dataRoot: root }, "theme.id", "moye");
  setSetting({ dataRoot: root }, "theme.id", "qingci");
  assert.equal(getSetting({ dataRoot: root }, "theme.id"), "qingci", "同键覆盖");
  setSetting({ dataRoot: root }, "other.key", "v");
  assert.deepEqual(allSettings({ dataRoot: root }), { "theme.id": "qingci", "other.key": "v" });
  closeDb(root);
});
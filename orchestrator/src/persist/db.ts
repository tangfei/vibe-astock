/**
 * 安装级持久化:SQLite(node:sqlite,Node ≥ 22 自带,零第三方依赖)落在 <dataRoot>/state.db。
 * 迁移走 schema_migrations 表:MIGRATIONS 按版本排,每个版本只应用一次;
 * 加新迁移 = 往数组里追加一条,老库重开时补跑没见过的版本。
 * 第一个住户是 settings 表(key-value):vr-theme(主题 id)等安装级默认值;
 * 浏览器里的按浏览器覆盖仍走 localStorage(web 侧 useTheme:本地选择优先,没有才跟安装级)。
 * 只存设置类小字符串,不存运行产物(那些各有自己的磁盘契约)。
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dbCache = new Map<string, DatabaseSync>();

export interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `CREATE TABLE IF NOT EXISTS settings (
            key        TEXT PRIMARY KEY,
            value      TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );`,
  },
];

const fileFor = (dataRoot: string): string => path.join(dataRoot, "state.db");

/** 打开(或复用)该数据区的 state.db 并跑迁移;模块级缓存,一个 dataRoot 一份连接 */
export function openDb(dataRoot: string): DatabaseSync {
  const file = fileFor(dataRoot);
  const hit = dbCache.get(file);
  if (hit) return hit;
  fs.mkdirSync(dataRoot, { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
             version    INTEGER PRIMARY KEY,
             applied_at TEXT NOT NULL
           );`);
  const done = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version),
  );
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(m.version, new Date().toISOString());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  dbCache.set(file, db);
  return db;
}

/** 关掉并丢缓存(测试重开库用;生产一路复用连接) */
export function closeDb(dataRoot: string): void {
  const file = fileFor(dataRoot);
  const db = dbCache.get(file);
  if (db) {
    db.close();
    dbCache.delete(file);
  }
}

/** 全部安装级设置;没设过的键不出现 */
export function allSettings(ctx: { dataRoot: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of openDb(ctx.dataRoot).prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[]) {
    out[r.key] = r.value;
  }
  return out;
}

export function getSetting(ctx: { dataRoot: string }, key: string): string | null {
  const row = openDb(ctx.dataRoot).prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value?: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(ctx: { dataRoot: string }, key: string, value: string): void {
  openDb(ctx.dataRoot)
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .run(key, value, new Date().toISOString());
}
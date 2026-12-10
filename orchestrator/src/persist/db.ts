/**
 * 安装级持久化:两种后端、同一套迁移契约、同一张 settings 表。
 *
 * - 默认 SQLite(node:sqlite,Node ≥ 22 自带,零第三方依赖),落在 <dataRoot>/state.db;
 * - 设了 `VRA_PG_URL`(postgres://用户:密码@主机:端口/库名)就切 PostgreSQL(pg 驱动**懒加载** ——
 *   不用 pg 的机器连驱动都不加载;本机 / spark systemd / 免安装包这些路径保持零依赖);
 *   容器化部署由 compose 自带 db 服务并设好这个变量(见 docker-compose.yml)。
 * - 迁移走 schema_migrations 表:MIGRATIONS 按版本排,每个版本只应用一次;
 *   加新迁移 = 往数组里追加一条,老库重开时补跑没见过的版本。SQL 写得两边通用
 *   (TEXT PRIMARY KEY、ON CONFLICT … DO UPDATE 都支持;占位符不同:SQLite 用 ?、PG 用 $1)。
 * - 第一个住户是 settings 表(key-value):vr-theme(主题 id)等安装级默认值;
 *   浏览器里的按浏览器覆盖仍走 localStorage(web 侧 useTheme:本地选择优先,没有才跟安装级)。
 * - 只存设置类小字符串,不存运行产物(那些各有自己的磁盘契约)。
 * - 切后端不搬数据:两边的 settings 各自独立(切过去等于安装级默认从头记,页面不受影响)。
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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

const SCHEMA_MIGRATIONS_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
          )`;

/** 打开并跑完迁移的后端实例:三个入口都是异步的(PG 天生异步;SQLite 侧把同步调用包成 Promise) */
interface Store {
  all(): Promise<Record<string, string>>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  close(): Promise<void>;
}

const stores = new Map<string, Promise<Store>>();

function pgUrl(): string | null {
  const u = process.env.VRA_PG_URL?.trim();
  return u && u.length > 0 ? u : null;
}

// ---- SQLite 后端(默认)----

function openSqliteStore(dataRoot: string): Store {
  fs.mkdirSync(dataRoot, { recursive: true });
  const db = new DatabaseSync(path.join(dataRoot, "state.db"));
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA_MIGRATIONS_SQL);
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
  return {
    async all() {
      const out: Record<string, string> = {};
      for (const r of db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[]) out[r.key] = r.value;
      return out;
    },
    async get(key) {
      const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value?: string } | undefined;
      return row?.value ?? null;
    },
    async set(key, value) {
      db.prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      ).run(key, value, new Date().toISOString());
    },
    async close() {
      db.close();
    },
  };
}

// ---- PostgreSQL 后端(VRA_PG_URL 设了才用)----

async function openPgStore(url: string): Promise<Store> {
  // 懒加载:没配 VRA_PG_URL 的部署(本机、spark、免安装包)不会加载 pg 驱动
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url });
  try {
    await pool.query(SCHEMA_MIGRATIONS_SQL);
    const { rows } = await pool.query<{ version: number | string }>("SELECT version FROM schema_migrations");
    const done = new Set(rows.map((r) => Number(r.version)));
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(m.sql);
        await client.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [m.version, new Date().toISOString()]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    }
  } catch (e) {
    await pool.end().catch(() => {});
    throw e;
  }
  return {
    async all() {
      const { rows } = await pool.query<{ key: string; value: string }>("SELECT key, value FROM settings");
      const out: Record<string, string> = {};
      for (const r of rows) out[r.key] = r.value;
      return out;
    },
    async get(key) {
      const { rows } = await pool.query<{ value: string }>("SELECT value FROM settings WHERE key = $1", [key]);
      return rows[0]?.value ?? null;
    },
    async set(key, value) {
      await pool.query(
        "INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, $3) " +
        "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at",
        [key, value, new Date().toISOString()],
      );
    },
    async close() {
      await pool.end();
    },
  };
}

/** 打开(或复用)存储并跑迁移;后端选择每次打开时读 VRA_PG_URL(改了变量重启进程即切) */
export async function openStore(ctx: { dataRoot: string }): Promise<Store> {
  const pg = pgUrl();
  const key = pg ? `pg:${pg}` : `sqlite:${path.join(ctx.dataRoot, "state.db")}`;
  let hit = stores.get(key);
  if (!hit) {
    hit = pg ? openPgStore(pg) : (async (): Promise<Store> => openSqliteStore(ctx.dataRoot))();
    stores.set(key, hit);
  }
  return hit.catch((e: unknown) => {
    stores.delete(key); // 打开失败不进缓存:下次(比如 pg 刚起来)重新开
    throw e;
  });
}

/** 关掉并丢缓存(测试重开库用;生产一路复用连接) */
export async function closeStore(ctx: { dataRoot: string }): Promise<void> {
  const pg = pgUrl();
  const key = pg ? `pg:${pg}` : `sqlite:${path.join(ctx.dataRoot, "state.db")}`;
  const hit = stores.get(key);
  stores.delete(key);
  if (hit) await (await hit).close();
}

/** 全部安装级设置;没设过的键不出现 */
export async function allSettings(ctx: { dataRoot: string }): Promise<Record<string, string>> {
  return (await openStore(ctx)).all();
}

export async function getSetting(ctx: { dataRoot: string }, key: string): Promise<string | null> {
  return (await openStore(ctx)).get(key);
}

export async function setSetting(ctx: { dataRoot: string }, key: string, value: string): Promise<void> {
  await (await openStore(ctx)).set(key, value);
}
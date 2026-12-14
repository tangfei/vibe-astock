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
 * - 2026-12-12 起还有四位住户:beta_users(内测用户的邀请口令哈希,明文口令不落库)、
 *   refresh_log(谁刷新了 = 共享入库的账)、view_snapshots(取数快照入库,跨重启存活)、
 *   page_accounts(页面账户:用户名 + 密码登录,只存 scrypt 哈希)。
 * - 配置与小账本进库;大运行产物(研究运行、上传资料)仍各走自己的磁盘契约,不塞进库。
 * - 切后端不搬数据:两边的 settings 各自独立(切过去等于安装级默认从头记,页面不受影响)。
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { privateStoreSchema } from "../data_scope.ts";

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
  {
    // 内测用户管理(2026-12-12):口令只存哈希;刷新记录归到具体的人(谁刷新了 = 共享入库的账)。
    // role:admin 能管用户与看刷新账本,member 只能刷数(2026-12-12 Simon:用户分管理员和普通用户)
    version: 2,
    sql: `CREATE TABLE IF NOT EXISTS beta_users (
            id           TEXT PRIMARY KEY,
            token_hash   TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            role         TEXT NOT NULL DEFAULT 'member',
            revoked      INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            last_seen_at TEXT
          );
          CREATE TABLE IF NOT EXISTS refresh_log (
            id         TEXT PRIMARY KEY,
            actor      TEXT NOT NULL,
            endpoint   TEXT NOT NULL,
            outcome    TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS refresh_log_created_idx ON refresh_log (created_at);`,
  },
  {
    // 取数快照入库(2026-12-12):页面打开读上次结果的那份数据进库,跨重启存活、可查询;
    // 旧的 .local/snapshots/ 文件在第一次用到时一次性搬进来(搬完文件层不再是来源)
    version: 3,
    sql: `CREATE TABLE IF NOT EXISTS view_snapshots (
            key        TEXT PRIMARY KEY,
            payload    TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );`,
  },
  {
    // 页面账户(2026-12-12):用户名 + 密码登录页面(管理员在系统配置页建账户,owner 的 admin 账户由本人种)。
    // 密码只存 scrypt 哈希(随机盐,盐在哈希串里);撤销 = 删行 —— 签了 created_at 的账户 cookie 随之失效。
    version: 4,
    sql: `CREATE TABLE IF NOT EXISTS page_accounts (
            id            TEXT PRIMARY KEY,
            username      TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role          TEXT NOT NULL DEFAULT 'member',
            created_at    TEXT NOT NULL
          );`,
  },
  { version: 5, sql: `ALTER TABLE page_accounts ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;` },
  { version: 6, sql: `CREATE TABLE IF NOT EXISTS shared_items (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_name TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, audience TEXT NOT NULL, created_at TEXT NOT NULL
    );` },
  { version: 7, sql: `INSERT INTO settings (key,value,updated_at)
      SELECT 'system.legacy-account', id, created_at FROM page_accounts WHERE role = 'admin'
      ORDER BY CASE WHEN username = 'admin' THEN 0 ELSE 1 END, created_at LIMIT 1
      ON CONFLICT(key) DO NOTHING;` },
  { version: 8, sql: `ALTER TABLE page_accounts ADD COLUMN session_version TEXT NOT NULL DEFAULT '';` },
  { version: 9, sql: `DROP TABLE IF EXISTS beta_users;` },
  {
    // 最近登录时间(2026-12-14):登录成功时写一次;NULL = 没登录过或迁移前登录的,名单写「无记录」不猜。
    version: 10, sql: `ALTER TABLE page_accounts ADD COLUMN last_login_at TEXT;`,
  },
];

const SCHEMA_MIGRATIONS_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
          )`;

/** 打开并跑完迁移的后端实例:入口都是异步的(PG 天生异步;SQLite 侧把同步调用包成 Promise) */
interface QueryStore {
  rows(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  run(sql: string, params?: unknown[]): Promise<void>;
}
interface Store extends QueryStore {
  accountTransaction<T>(fn: (store: QueryStore) => Promise<T>): Promise<T>;
  all(): Promise<Record<string, string>>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  /** 跑一条查询、回所有行(SQLite 原生 ?;PG 侧自动换成 $n) */
  rows(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  /** 跑一条写入,不回行 */
  run(sql: string, params?: unknown[]): Promise<void>;
  close(): Promise<void>;
}

/** ? 占位符换成 $1..$n(PG 的写法);SQLite 认 ? ,原样用 */
function pgSql(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

const stores = new Map<string, Promise<Store>>();
/** 已经打开的实例(closeAllStoresSync 要同步拿到句柄):openStore 解出后加入,close 系列移除 */
const opened = new Set<Store>();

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
  let accountTail = Promise.resolve();
  return {
    async accountTransaction(fn) {
      const task = accountTail.then(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn({
            async rows(sql, params = []) { return db.prepare(sql).all(...params as never[]) as Record<string, unknown>[]; },
            async run(sql, params = []) { db.prepare(sql).run(...params as never[]); },
          });
          db.exec("COMMIT"); return result;
        } catch (e) { db.exec("ROLLBACK"); throw e; }
      });
      accountTail = task.then(() => {}, () => {});
      return task;
    },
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
    async rows(sql, params = []) {
      return db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[];
    },
    async run(sql, params = []) {
      db.prepare(sql).run(...(params as never[]));
    },
    async close() {
      db.close();
    },
  };
}

// ---- PostgreSQL 后端(VRA_PG_URL 设了才用)----

async function openPgStore(url: string, schema: string | null = null): Promise<Store> {
  // 懒加载:没配 VRA_PG_URL 的部署(本机、spark、免安装包)不会加载 pg 驱动
  const { Pool } = await import("pg");
  if (schema) {
    const setup = new Pool({ connectionString: url });
    try { await setup.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`); } finally { await setup.end(); }
  }
  const pool = new Pool({ connectionString: url, ...(schema ? { options: `-c search_path=${schema}` } : {}) });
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
    async accountTransaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("LOCK TABLE page_accounts IN SHARE ROW EXCLUSIVE MODE");
        const result = await fn({
          async rows(sql, params = []) { return (await client.query(pgSql(sql), params)).rows as Record<string, unknown>[]; },
          async run(sql, params = []) { await client.query(pgSql(sql), params); },
        });
        await client.query("COMMIT"); return result;
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
      finally { client.release(); }
    },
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
    async rows(sql, params = []) {
      const { rows: out } = await pool.query(pgSql(sql), params);
      return out as Record<string, unknown>[];
    },
    async run(sql, params = []) {
      await pool.query(pgSql(sql), params);
    },
    async close() {
      await pool.end();
    },
  };
}

/** 打开(或复用)存储并跑迁移;后端选择每次打开时读 VRA_PG_URL(改了变量重启进程即切) */
export async function openStore(ctx: { dataRoot: string }): Promise<Store> {
  const pg = pgUrl();
  const schema = privateStoreSchema(ctx.dataRoot);
  const key = pg ? `pg:${pg}:${schema ?? "public"}` : `sqlite:${path.join(ctx.dataRoot, "state.db")}`;
  let hit = stores.get(key);
  if (!hit) {
    hit = pg ? openPgStore(pg, schema) : (async (): Promise<Store> => openSqliteStore(ctx.dataRoot))();
    stores.set(key, hit);
  }
  const store = await hit.catch((e: unknown) => {
    stores.delete(key); // 打开失败不进缓存:下次(比如 pg 刚起来)重新开
    throw e;
  });
  opened.add(store);
  return store;
}

/** 关掉并丢缓存(测试重开库用;生产一路复用连接) */
export async function closeStore(ctx: { dataRoot: string }): Promise<void> {
  const pg = pgUrl();
  const key = pg ? `pg:${pg}:${privateStoreSchema(ctx.dataRoot) ?? "public"}` : `sqlite:${path.join(ctx.dataRoot, "state.db")}`;
  const hit = stores.get(key);
  stores.delete(key);
  if (hit) {
    const store = await hit;
    opened.delete(store);
    await store.close();
  }
}

/**
 * 同步关掉所有已打开的库。🔴 Windows 上 state.db 还被 SQLite 握着句柄时 `rmSync` 临时目录会 EBUSY ——
 * 测试清理先调这个再删目录(同步函数,finally / 同步测试体里都能用)。
 * SQLite 的 close 本来就是同步的;PG 的 close 是网络收尾,fire-and-forget,不占文件。
 * 生产不在中途调:连接一路复用,进程退出自然释放。
 */
export function closeAllStoresSync(): void {
  const all = [...opened];
  opened.clear();
  stores.clear();
  for (const store of all) {
    try { void store.close().catch(() => { /* 已经坏了就丢 */ }); } catch { /* 同上 */ }
  }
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

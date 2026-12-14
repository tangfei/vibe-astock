/** Administrator-created accounts, password hashing, session version revocation and account lifecycle. */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

import { ensureAccessToken } from "../access_token.ts";
import { parseAccountCookieValue, verifyAccountCookieValue } from "../account_cookie.ts";
import type { AccessRole } from "./access_users.ts";
import { openStore } from "./db.ts";

type Ctx = { repoRoot: string; dataRoot: string };

/** 用户名:1–40 位,字母、数字、_ . -(与访问口令同一类安全字符集,cookie / URL / HTTP 头都放得下) */
export const ACCOUNT_USERNAME_RE = /^[A-Za-z0-9_.-]{1,40}$/;
export const ACCOUNT_PASSWORD_MIN = 8;
export const ACCOUNT_PASSWORD_MAX = 128;

/** scrypt 参数:N=2^14 是标准强度档(与 Node 文档示例同值);盐随机、每账户一份,存在哈希串里 */
const SCRYPT = { N: 16384, r: 8, p: 1 } as const;
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;

/** 账户的公开形状:不带密码哈希(列表、cookie 验证、响应都只给这些) */
export interface PageAccountRow { id: string; username: string; role: AccessRole; created_at: string; disabled?: boolean; last_login_at?: string | null }
/** 内部形状:带哈希(只有 checkPageAccountPassword 的比对用) */
interface PageAccountRecord extends PageAccountRow { password_hash: string; session_version: string }
const sessionStamp = (r: PageAccountRecord): string => r.session_version ? `${r.created_at}:${r.session_version}` : r.created_at;

const newId = (): string => randomBytes(8).toString("hex");
const isoNow = (): string => new Date().toISOString();
const roleOfRow = (v: unknown): AccessRole => v === "admin" ? "admin" : "member";
const publicOf = (r: PageAccountRecord): PageAccountRow => ({ id: r.id, username: r.username, role: r.role, created_at: r.created_at, last_login_at: r.last_login_at ?? null, ...(r.disabled ? { disabled: true } : {}) });

/** 哈希:`scrypt$<盐hex>$<哈希hex>` —— 盐在串里,验证时重算;不存明文 */
export function hashPassword(password: string): string {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const m = /^scrypt\$([0-9a-f]+)\$([0-9a-f]+)$/.exec(stored);
  if (!m) return false;
  const expected = Buffer.from(m[2]!, "hex");
  const actual = scryptSync(password, Buffer.from(m[1]!, "hex"), expected.length, SCRYPT);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** 用户名不存在时的陪跑哈希:让「不存在」与「密码错」耗时一样 */
const DUMMY_HASH = hashPassword(randomBytes(16).toString("hex"));

export async function findPageAccountByUsername(ctx: Ctx, username: string): Promise<PageAccountRecord | null> {
  const rows = await (await openStore(ctx)).rows("SELECT id, username, password_hash, role, created_at, disabled, session_version, last_login_at FROM page_accounts WHERE username = ?", [username]);
  const r = rows[0];
  if (!r) return null;
  return { id: String(r.id), username: String(r.username), password_hash: String(r.password_hash), role: roleOfRow(r.role), created_at: String(r.created_at), disabled: Number(r.disabled) === 1, session_version: String(r.session_version ?? ""), last_login_at: r.last_login_at == null ? null : String(r.last_login_at) };
}

/** 建账户:校验在路由层已做过一道,这里再挡一次(防御);重复用户名拒(表上有 UNIQUE 兜底竞态) */
export async function createPageAccount(ctx: Ctx, username: string, password: string, role: AccessRole = "member"): Promise<PageAccountRow> {
  const name = username.trim();
  if (!ACCOUNT_USERNAME_RE.test(name) || name === "owner") throw new Error("用户名要 1–40 位，owner 为系统保留名称");
  if (password.length < ACCOUNT_PASSWORD_MIN || password.length > ACCOUNT_PASSWORD_MAX) throw new Error(`密码要 ${ACCOUNT_PASSWORD_MIN}–${ACCOUNT_PASSWORD_MAX} 位`);
  if (role !== "admin" && role !== "member") throw new Error("角色只能是 admin 或 member");
  if (await findPageAccountByUsername(ctx, name)) throw new Error("这个用户名已经存在");
  const id = newId();
  const now = isoNow();
  await (await openStore(ctx)).run(
    "INSERT INTO page_accounts (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [id, name, hashPassword(password), role, now],
  );
  if (role === "admin") await (await openStore(ctx)).run("INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO NOTHING", ["system.legacy-account", id, now]);
  return { id, username: name, role, created_at: now };
}

/** 名单:不带密码哈希(库里也只有哈希) */
export async function listPageAccounts(ctx: Ctx): Promise<PageAccountRow[]> {
  const rows = await (await openStore(ctx)).rows("SELECT id, username, role, created_at, disabled, last_login_at FROM page_accounts ORDER BY created_at");
  return rows.map((r) => ({ id: String(r.id), username: String(r.username), role: roleOfRow(r.role), created_at: String(r.created_at), last_login_at: r.last_login_at == null ? null : String(r.last_login_at), ...(Number(r.disabled) === 1 ? { disabled: true } : {}) }));
}

/** 登录成功写一次最近登录时间。写失败不拦登录 —— 名单那一格写「无记录」,不为它把人挡在门外。 */
export async function touchLastLogin(ctx: Ctx, id: string): Promise<void> {
  try {
    await (await openStore(ctx)).run("UPDATE page_accounts SET last_login_at = ? WHERE id = ?", [isoNow(), id]);
  } catch { /* 登录时间记不下不该拖垮登录 */ }
}

/** 撤销 = 删行:签了 created_at 的 cookie 对不上(行没了 / 同名重建的行 created_at 变了),随之失效 */
export async function revokePageAccount(ctx: Ctx, id: string): Promise<boolean> {
  return (await openStore(ctx)).accountTransaction(async (store) => {
  const hit = await store.rows("SELECT id FROM page_accounts WHERE id = ?", [id]);
  if (!hit.length) return false;
  await store.run("DELETE FROM page_accounts WHERE id = ? AND (role <> 'admin' OR disabled = 1 OR (SELECT COUNT(*) FROM page_accounts WHERE role = 'admin' AND disabled = 0) > 1)", [id]);
  if ((await store.rows("SELECT id FROM page_accounts WHERE id = ?", [id])).length) throw new Error("不能撤销最后一位有效管理员");
  return true;
  });
}

/** 登录时验用户名 + 密码:过了回公开形状;不过回 null(用户名不存在也陪跑一遍 scrypt) */
export async function checkPageAccountPassword(ctx: Ctx, username: string, password: string): Promise<(PageAccountRow & { session_stamp: string }) | null> {
  const row = await findPageAccountByUsername(ctx, username.trim());
  if (!row) {
    verifyPassword(password, DUMMY_HASH);
    return null;
  }
  if (!verifyPassword(password, row.password_hash) || row.disabled) return null;
  return { ...publicOf(row), session_stamp: sessionStamp(row) };
}

/**
 * acct.* cookie → 账户行:主口令验签,再查表。
 * 行不在(已撤销)/ 签名对不上(同名重建 / 被改)/ 主口令读不出 → null。
 * /access/verify(页面服务器的门问的就是它)与 API 的 cookie 白名单共用这一份。
 */
export async function resolveAccountCookie(ctx: Ctx, value: string): Promise<PageAccountRow | null> {
  const parsed = parseAccountCookieValue(value);
  if (!parsed || !ACCOUNT_USERNAME_RE.test(parsed.username)) return null;
  let key = "";
  try { key = ensureAccessToken(ctx.repoRoot).token; } catch { return null; }
  const row = await findPageAccountByUsername(ctx, parsed.username);
  if (!row || row.disabled) return null;
  return verifyAccountCookieValue(key, value, sessionStamp(row)) ? publicOf(row) : null;
}

export async function updatePageAccount(ctx: Ctx, id: string, patch: { role?: AccessRole; disabled?: boolean; password?: string }): Promise<void> {
  return (await openStore(ctx)).accountTransaction(async (store) => {
  const row = (await store.rows("SELECT id, role, disabled FROM page_accounts WHERE id = ?", [id]))[0];
  if (!row) throw new Error("账户不存在");
  if (patch.role !== undefined && patch.role !== "admin" && patch.role !== "member") throw new Error("角色无效");
  if (patch.disabled !== undefined && typeof patch.disabled !== "boolean") throw new Error("状态无效");
  if (patch.password !== undefined && (patch.password.length < ACCOUNT_PASSWORD_MIN || patch.password.length > ACCOUNT_PASSWORD_MAX)) throw new Error("密码要 8–128 位");
  const role = patch.role ?? String(row.role);
  const disabled = patch.disabled === undefined ? Number(row.disabled) : patch.disabled ? 1 : 0;
  const fields = ["role = ?", "disabled = ?", "session_version = ?"];
  const values: unknown[] = [role, disabled, newId()];
  if (patch.password !== undefined) { fields.push("password_hash = ?"); values.push(hashPassword(patch.password)); }
  values.push(id, role, disabled);
  await store.run(`UPDATE page_accounts SET ${fields.join(", ")} WHERE id = ? AND (role <> 'admin' OR disabled = 1 OR (? = 'admin' AND ? = 0) OR (SELECT COUNT(*) FROM page_accounts WHERE role = 'admin' AND disabled = 0) > 1)`, values);
  const after = (await store.rows("SELECT role, disabled FROM page_accounts WHERE id = ?", [id]))[0];
  if (after?.role !== role || Number(after?.disabled) !== disabled) throw new Error("不能停用或降级最后一位有效管理员");
  });
}

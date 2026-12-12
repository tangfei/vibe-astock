/**
 * 页面账户(2026-12-12):用户名 + 密码登录页面 —— 与邀请口令(管理员发一串给对方)是两条路:
 * 账户由管理员在系统配置页建,持有人用用户名 + 密码进门。
 *
 * - 密码只存 scrypt 哈希(随机盐,盐在哈希串里);明文只在请求里,不落库、不进日志;
 * - 用户名不存在时也跑同一遍 scrypt 再拒:响应时间也不泄露「这个用户名存不存在」;
 * - cookie 值 acct.* 的签发 / 解析 / 验签在 account_cookie.ts(纯函数);签名载荷含 created_at ——
 *   撤销 = 删行(表没有 revoked 列),删行或同名重建后旧 cookie 自然失效;
 * - 角色沿用 beta_users 的 admin / member:admin 管账户与用户,member 只进门用功能。
 */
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
export interface PageAccountRow { id: string; username: string; role: AccessRole; created_at: string }
/** 内部形状:带哈希(只有 checkPageAccountPassword 的比对用) */
interface PageAccountRecord extends PageAccountRow { password_hash: string }

const newId = (): string => randomBytes(8).toString("hex");
const isoNow = (): string => new Date().toISOString();
const roleOfRow = (v: unknown): AccessRole => v === "admin" ? "admin" : "member";
const publicOf = (r: PageAccountRecord): PageAccountRow => ({ id: r.id, username: r.username, role: r.role, created_at: r.created_at });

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
  const rows = await (await openStore(ctx)).rows("SELECT id, username, password_hash, role, created_at FROM page_accounts WHERE username = ?", [username]);
  const r = rows[0];
  if (!r) return null;
  return { id: String(r.id), username: String(r.username), password_hash: String(r.password_hash), role: roleOfRow(r.role), created_at: String(r.created_at) };
}

/** 建账户:校验在路由层已做过一道,这里再挡一次(防御);重复用户名拒(表上有 UNIQUE 兜底竞态) */
export async function createPageAccount(ctx: Ctx, username: string, password: string, role: AccessRole = "member"): Promise<PageAccountRow> {
  const name = username.trim();
  if (!ACCOUNT_USERNAME_RE.test(name)) throw new Error("用户名要 1–40 位,只能用字母、数字、_ . -");
  if (password.length < ACCOUNT_PASSWORD_MIN || password.length > ACCOUNT_PASSWORD_MAX) throw new Error(`密码要 ${ACCOUNT_PASSWORD_MIN}–${ACCOUNT_PASSWORD_MAX} 位`);
  if (role !== "admin" && role !== "member") throw new Error("角色只能是 admin 或 member");
  if (await findPageAccountByUsername(ctx, name)) throw new Error("这个用户名已经存在");
  const id = newId();
  const now = isoNow();
  await (await openStore(ctx)).run(
    "INSERT INTO page_accounts (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [id, name, hashPassword(password), role, now],
  );
  return { id, username: name, role, created_at: now };
}

/** 名单:不带密码哈希(库里也只有哈希) */
export async function listPageAccounts(ctx: Ctx): Promise<PageAccountRow[]> {
  const rows = await (await openStore(ctx)).rows("SELECT id, username, role, created_at FROM page_accounts ORDER BY created_at");
  return rows.map((r) => ({ id: String(r.id), username: String(r.username), role: roleOfRow(r.role), created_at: String(r.created_at) }));
}

/** 撤销 = 删行:签了 created_at 的 cookie 对不上(行没了 / 同名重建的行 created_at 变了),随之失效 */
export async function revokePageAccount(ctx: Ctx, id: string): Promise<boolean> {
  const store = await openStore(ctx);
  const hit = await store.rows("SELECT id FROM page_accounts WHERE id = ?", [id]);
  if (!hit.length) return false;
  await store.run("DELETE FROM page_accounts WHERE id = ?", [id]);
  return true;
}

/** 登录时验用户名 + 密码:过了回公开形状;不过回 null(用户名不存在也陪跑一遍 scrypt) */
export async function checkPageAccountPassword(ctx: Ctx, username: string, password: string): Promise<PageAccountRow | null> {
  const row = await findPageAccountByUsername(ctx, username.trim());
  if (!row) {
    verifyPassword(password, DUMMY_HASH);
    return null;
  }
  if (!verifyPassword(password, row.password_hash)) return null;
  return publicOf(row);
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
  if (!row) return null;
  return verifyAccountCookieValue(key, value, row.created_at) ? publicOf(row) : null;
}
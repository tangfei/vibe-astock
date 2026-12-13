/**
 * 账户登录 cookie(2026-12-12):/access/account-login 用用户名 + 密码验过后签发,
 * 页面服务器的门与 API 的 /access/verify、cookie 白名单都拿它认人。
 *
 * 值格式:acct.<base64url(username)>.<expires_at>.<hex hmac-sha256> ——
 * - HMAC 密钥是主访问口令(与门、邀请口令同源:.local/access.token / VRA_ACCESS_TOKEN);
 * - 签名载荷包含用户名、账户创建时间与会话版本、到期时间:撤销、密码/角色变更或退出会使旧会话失效;
 *   旧 cookie 的签名对不上新行 —— 失效是自然的,不用逐条拉黑 cookie;
 * - 字符集只有字母、数字、-、_、. —— 拼进 Set-Cookie 头没有注入面。
 *
 * 纯函数:不碰库、不读环境变量。签发方在 API;验签需要账户行的 created_at(cookie 里不带,
 * 免得把创建时间也暴露给持有 cookie 的人),由调用方查表后传进来 —— 见 persist/page_accounts.ts 的 resolveAccountCookie。
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const ACCOUNT_COOKIE_PREFIX = "acct.";

/** createdAt 参数由签发方提供账户创建时间与会话版本组成的 stamp。 */
const payloadOf = (username: string, createdAt: string, expiresAt: number): string => `${username}\n${createdAt}\n${expiresAt}`;
export const ACCOUNT_SESSION_SECONDS = 30 * 24 * 3600;

/** 签发:cookie 值(不含 cookie 名 —— Set-Cookie 头由调用方拼) */
export function issueAccountCookieValue(key: string, username: string, createdAt: string, now = Date.now()): string {
  const expiresAt = Math.floor(now / 1000) + ACCOUNT_SESSION_SECONDS;
  const mac = createHmac("sha256", key).update(payloadOf(username, createdAt, expiresAt), "utf8").digest("hex");
  return `${ACCOUNT_COOKIE_PREFIX}${Buffer.from(username, "utf8").toString("base64url")}.${expiresAt}.${mac}`;
}

/** 解析:只看格式与用户名,不验签 —— 验签要的 created_at 在表里,调用方先查行再交给 verifyAccountCookieValue */
export function parseAccountCookieValue(value: string): { username: string; expiresAt: number; mac: string } | null {
  if (!value.startsWith(ACCOUNT_COOKIE_PREFIX)) return null;
  const parts = value.slice(ACCOUNT_COOKIE_PREFIX.length).split(".");
  if (parts.length !== 3) return null;
  const [encoded, expires, mac] = parts;
  if (!encoded || !expires || !/^\d{10,11}$/.test(expires) || !mac || !/^[0-9a-f]{64}$/.test(mac)) return null;
  let username = "";
  try { username = Buffer.from(encoded, "base64url").toString("utf8"); } catch { return null; }
  // base64url 解码是宽的:再编码回去比一次,非规范编码与垃圾都拒
  if (!username || username.includes("\n") || Buffer.from(username, "utf8").toString("base64url") !== encoded) return null;
  return { username, expiresAt: Number(expires), mac };
}

/** 验签:用账户行的 created_at 重算 HMAC,常数时间比对;行被删 / 同名重建 / 签名被改 → false */
export function verifyAccountCookieValue(key: string, value: string, createdAt: string, now = Date.now()): boolean {
  const parsed = parseAccountCookieValue(value);
  if (!parsed) return false;
  if (parsed.expiresAt <= Math.floor(now / 1000) || parsed.expiresAt > Math.floor(now / 1000) + ACCOUNT_SESSION_SECONDS + 60) return false;
  const expected = Buffer.from(createHmac("sha256", key).update(payloadOf(parsed.username, createdAt, parsed.expiresAt), "utf8").digest("hex"), "hex");
  const actual = Buffer.from(parsed.mac, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

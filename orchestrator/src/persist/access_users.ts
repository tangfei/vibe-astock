/**
 * 内测用户与刷新账本(2026-12-12 Simon:给朋友内测,得知道是谁刷新了 —— 谁刷新 = 共享入库的账)。
 *
 * - beta_users:邀请口令只存 SHA-256 哈希,明文只在创建那一次交还,不落库、不进日志;
 * - 主口令(.local/access.token / VRA_ACCESS_TOKEN,与页面服务器的门同源)是部署者本人,actor = "owner";
 * - refresh_log:每次显式刷新记一行(谁 / 哪个端点 / 成没成 / 时刻),系统配置页可查;定时任务记 actor = "schedule";
 * 🔴 口令比对走 timingSafeEqual;撤销过的立即不认;last_seen_at 只在验通过时更新。
 * 不荐股、不碰台账:这里管的是「谁能开门、谁刷过数」,台账里的数字一概不读、不发。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { ensureAccessToken } from "../access_token.ts";
import { openStore } from "./db.ts";

type Ctx = { repoRoot: string; dataRoot: string };

/** 角色:admin = 部署者本人或被他提权的内测用户(管用户、看刷新账本);member = 普通内测用户(只刷数) */
export type AccessRole = "admin" | "member";

export interface BetaUser {
  id: string;
  display_name: string;
  role: AccessRole;
  revoked: boolean;
  created_at: string;
  last_seen_at: string | null;
}
export interface RefreshLogRow { id: string; actor: string; endpoint: string; outcome: string; created_at: string }

const digest = (v: string): string => createHash("sha256").update(v, "utf8").digest("hex");
const newId = (): string => randomBytes(8).toString("hex");
const isoNow = (): string => new Date().toISOString();

/** 邀请口令:和访问口令同一字符集与长度(32 位 base64url,cookie / URL 都安全) */
export function newInviteToken(): string {
  return randomBytes(24).toString("base64url");
}

const boolOf = (v: unknown): boolean => v === 1 || v === true;

const roleOfRow = (v: unknown): AccessRole => v === "admin" ? "admin" : "member";
const isRole = (v: unknown): v is AccessRole => v === "admin" || v === "member";

/** 建一个内测用户:回明文口令(只这一次)与用户记录。名字截到 40 字,空名字拒;默认 member,admin 只由管理员提权 */
export async function createBetaUser(ctx: Ctx, displayName: string, role: AccessRole = "member"): Promise<{ user: BetaUser; token: string }> {
  const name = displayName.trim().slice(0, 40);
  if (!name) throw new Error("给内测用户起个名字(最多 40 字)");
  const token = newInviteToken();
  const id = newId();
  const now = isoNow();
  await (await openStore(ctx)).run(
    "INSERT INTO beta_users (id, token_hash, display_name, role, revoked, created_at, last_seen_at) VALUES (?, ?, ?, ?, 0, ?, NULL)",
    [id, digest(token), name, role, now],
  );
  return { user: { id, display_name: name, role, revoked: false, created_at: now, last_seen_at: null }, token };
}

export async function listBetaUsers(ctx: Ctx): Promise<BetaUser[]> {
  const rows = await (await openStore(ctx)).rows("SELECT id, display_name, role, revoked, created_at, last_seen_at FROM beta_users ORDER BY created_at");
  return rows.map((r) => ({
    id: String(r.id), display_name: String(r.display_name), role: roleOfRow(r.role), revoked: boolOf(r.revoked),
    created_at: String(r.created_at), last_seen_at: r.last_seen_at == null ? null : String(r.last_seen_at),
  }));
}

/** 提权 / 降权:admin ↔ member。返回是否改到这个人 */
export async function setBetaUserRole(ctx: Ctx, id: string, role: AccessRole): Promise<boolean> {
  if (!isRole(role)) return false;
  const store = await openStore(ctx);
  const hit = await store.rows("SELECT id FROM beta_users WHERE id = ?", [id]);
  if (!hit.length) return false;
  await store.run("UPDATE beta_users SET role = ? WHERE id = ?", [role, id]);
  return true;
}

/** 撤销:之后这条口令验不过(已登录的 cookie 在门那边最多再活一个校验缓存窗口) */
export async function revokeBetaUser(ctx: Ctx, id: string): Promise<boolean> {
  const store = await openStore(ctx);
  const hit = await store.rows("SELECT id FROM beta_users WHERE id = ?", [id]);
  if (!hit.length) return false;
  await store.run("UPDATE beta_users SET revoked = 1 WHERE id = ?", [id]);
  return true;
}

/**
 * 验一个口令:主口令 → owner(admin);没撤销的邀请口令 → 它的名字与库里的角色;其余不认。
 * 验通过时顺手更新 last_seen_at(系统配置页看「谁最近来过」)。
 */
export async function verifyAccessToken(ctx: Ctx, token: string): Promise<{ ok: boolean; actor: string | null; role: AccessRole | null }> {
  if (typeof token !== "string" || !token) return { ok: false, actor: null, role: null };
  let master = "";
  try { master = ensureAccessToken(ctx.repoRoot).token; }
  catch { /* 主口令坏了(文件被改坏 / 环境变量不合格):只剩邀请口令这条路 */ }
  if (master && timingSafeEqual(Buffer.from(digest(token)), Buffer.from(digest(master)))) return { ok: true, actor: "owner", role: "admin" };
  const rows = await (await openStore(ctx)).rows("SELECT id, display_name, role, revoked FROM beta_users WHERE token_hash = ?", [digest(token)]);
  const u = rows[0];
  if (!u || boolOf(u.revoked)) return { ok: false, actor: null, role: null };
  await (await openStore(ctx)).run("UPDATE beta_users SET last_seen_at = ? WHERE id = ?", [isoNow(), String(u.id)]);
  return { ok: true, actor: String(u.display_name), role: roleOfRow(u.role) };
}

/** 刷新账本:每次显式刷新记一行。记不下(库坏了)不拦取数 —— 账本是账本,取数是取数 */
export async function logRefresh(ctx: Ctx, actor: string, endpoint: string, outcome: "ok" | "failed"): Promise<void> {
  try {
    await (await openStore(ctx)).run(
      "INSERT INTO refresh_log (id, actor, endpoint, outcome, created_at) VALUES (?, ?, ?, ?, ?)",
      [newId(), actor, endpoint, outcome, isoNow()],
    );
  } catch { /* 账本坏了不该拖垮取数 */ }
}

export async function listRefreshLog(ctx: Ctx, limit = 200): Promise<RefreshLogRow[]> {
  const rows = await (await openStore(ctx)).rows(
    "SELECT id, actor, endpoint, outcome, created_at FROM refresh_log ORDER BY created_at DESC LIMIT ?",
    [Math.max(1, Math.min(1000, Math.floor(limit)))],
  );
  return rows.map((r) => ({ id: String(r.id), actor: String(r.actor), endpoint: String(r.endpoint), outcome: String(r.outcome), created_at: String(r.created_at) }));
}

// ── 登录口令的暴力尝试闸门(页面服务器转过来的是本机回环;按进程记一个全局窗口就够) ──
const LOGIN_MAX_PER_MIN = 20;
const loginWindow = { at: 0, n: 0 };

/** 这一分钟里登录试了几次:超了就拒(口令 32 位猜不动,但门还是留一道) */
export function loginRateLimited(): boolean {
  const now = Date.now();
  if (now - loginWindow.at > 60_000) { loginWindow.at = now; loginWindow.n = 0; }
  loginWindow.n += 1;
  return loginWindow.n > LOGIN_MAX_PER_MIN;
}

/** 测试用:清闸门计数 */
export function resetLoginWindow(): void { loginWindow.at = 0; loginWindow.n = 0; }
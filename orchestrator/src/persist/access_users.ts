/** Account roles, refresh audit and login rate limiting. */
import { randomBytes } from "node:crypto";
import { openStore } from "./db.ts";
type Ctx = { repoRoot: string; dataRoot: string };
export type AccessRole = "admin" | "member";
export interface RefreshLogRow { id: string; actor: string; endpoint: string; outcome: string; created_at: string }
const newId = (): string => randomBytes(8).toString("hex");
const isoNow = (): string => new Date().toISOString();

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
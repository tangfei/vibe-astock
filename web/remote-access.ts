import { LOGIN_HTML } from "./login-page.ts";
import type { IncomingMessage, ServerResponse } from "node:http";

import { isValidAccessToken } from "../orchestrator/src/access_token.ts";
import { ACCOUNT_COOKIE_PREFIX } from "../orchestrator/src/account_cookie.ts";
import { ACCESS_COOKIE } from "../orchestrator/src/brand.ts";

/** Remote account authentication and same-origin request checks. Only signed account sessions are accepted. */

type Next = (error?: unknown) => void;
export type Middleware = (req: IncomingMessage, res: ServerResponse, next: Next) => void;

export { ACCESS_COOKIE };

/** API /access/verify 的回答:actor = "owner" 或用户名字;role 决定后端让不让管用户 / 看刷新账本 */
export interface VerifyResult { ok: true; actor: string; role: "admin" | "member" }

/** 门上注入的验口令函数(vite.config 接本机 API):回 null / 抛错 = 不认 */
export type TokenVerifier = (token: string) => Promise<VerifyResult | null>;

/** 门在请求上贴的身份;代理读它转成 x-vra-actor / x-vra-role 头(名字百分号编码,HTTP 头只认 Latin-1) */
type Identified = IncomingMessage & { vraActor?: string; vraRole?: "admin" | "member" };
export const gateActor = (req: IncomingMessage): string | undefined => (req as Identified).vraActor;
export const gateRole = (req: IncomingMessage): "admin" | "member" | undefined => (req as Identified).vraRole;


function cookieValue(req: IncomingMessage, name: string): string | null {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function firstValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] ?? "" : value ?? "";
  return (raw.split(",")[0] ?? "").trim();
}

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };




function deny(req: IncomingMessage, res: ServerResponse): void {
  if (String(req.url ?? "").startsWith("/api/")) {
    res.writeHead(401, { ...NO_STORE, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "access_required", message: "请使用管理员创建的账户登录。" }));
    return;
  }
  res.writeHead(401, { ...NO_STORE, "Content-Type": "text/html; charset=utf-8" });
  res.end(LOGIN_HTML);
}

export interface AccessGateOptions {
  /** 部署者给的公网根地址(`--public-url`,经 VRA_PUBLIC_URL 传进来):是 https 就一律给 cookie 加 Secure */
  publicUrl?: string | null;

  verify?: TokenVerifier;
  /** 验过 / 验不过的缓存时长:同一口令 30 秒内不重复问 API(撤销最多晚一个窗口生效) */
  verifyTtlMs?: number;
}

const LOOPBACK_HOST = /^(?:(?:[a-z0-9-]+\.)*localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i;

/**
 * 浏览器这次是不是经 https 打开的 —— 任一证据成立就给访问 cookie 加 Secure:
 * - 部署者给的公网地址是 https;
 * - 代理标了 https(X-Forwarded-Proto / Forwarded 的 proto= / X-Forwarded-Ssl: on);
 * - 带了 Fetch Metadata(Sec-Fetch-*)且浏览器看到的主机不是本机:浏览器只对 https 与本机地址发这组头。
 * 都没有(代理把 Host 改成内部地址、也不标协议,又没给 --public-url)就判断不了,按明文处理 ——
 * 启动器因此提示部署者加 --public-url。
 */
export function requestIsHttps(req: IncomingMessage, publicUrl?: string | null): boolean {
  if (publicUrl && /^https:\/\//i.test(publicUrl)) return true;
  if (firstValue(req.headers["x-forwarded-proto"]).toLowerCase() === "https") return true;
  if (/(?:^|[;,\s])proto="?https"?(?:[;,\s]|$)/i.test(String(req.headers.forwarded ?? ""))) return true;
  if (firstValue(req.headers["x-forwarded-ssl"]).toLowerCase() === "on") return true;
  const fetchMetadata = req.headers["sec-fetch-site"] !== undefined || req.headers["sec-fetch-mode"] !== undefined;
  const host = firstValue(req.headers["x-forwarded-host"]) || firstValue(req.headers.host);
  return fetchMetadata && host !== "" && !LOOPBACK_HOST.test(host);
}

export function createAccessGate(signingKey: string, opts: AccessGateOptions = {}): Middleware {
  if (!isValidAccessToken(signingKey)) throw new Error("Invalid session signing key");
  const verified = new Map<string, { result: VerifyResult | null; at: number }>();
  const verify = async (value: string): Promise<VerifyResult | null> => {
    if (!opts.verify) return null;
    const cached = verified.get(value);
    if (cached && Date.now() - cached.at < (opts.verifyTtlMs ?? 30000)) return cached.result;
    let result: VerifyResult | null = null;
    try { result = await opts.verify(value); } catch { result = null; }
    if (verified.size > 1000) verified.clear();
    verified.set(value, { result, at: Date.now() });
    return result;
  };
  return (req, res, next) => {
    let url: URL;
    try { url = new URL(req.url ?? "/", "http://gate.invalid"); } catch { deny(req, res); return; }
    if (req.method === "POST" && url.pathname === "/api/access/account-login") { next(); return; }
    const cookie = cookieValue(req, ACCESS_COOKIE);
    if (!cookie?.startsWith(ACCOUNT_COOKIE_PREFIX)) { deny(req, res); return; }
    return verify(cookie).then((account) => {
      if (!account) { deny(req, res); return; }
      const identified = req as Identified;
      identified.vraActor = account.actor;
      identified.vraRole = account.role;
      next();
    }).catch(() => deny(req, res));
  };
}

function originHost(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Origin 只该是「协议 + 主机」,带路径 / 尾斜杠的一律当伪造
    return origin === `${url.protocol}//${url.host}` ? url.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * 从网页聊天、邮件里点开链接 = 跨站的**整页打开**(Sec-Fetch-Mode: navigate + Dest: document)。
 * 它已经过了口令门、只读不写,放行;接口(/api)、写请求、嵌进别人页面的 iframe 仍按来源拒。
 */
function isTopLevelPageOpen(req: IncomingMessage): boolean {
  const method = String(req.method ?? "GET").toUpperCase();
  return (method === "GET" || method === "HEAD")
    && req.headers["sec-fetch-mode"] === "navigate"
    && req.headers["sec-fetch-dest"] === "document"
    && !String(req.url ?? "").startsWith("/api");  // 与代理同口径:/api 开头的都转给后端
}

export function createRemoteOriginGuard(): Middleware {
  return (req, res, next) => {
    const site = req.headers["sec-fetch-site"];
    const origin = req.headers.origin;
    let ok = true;
    if (site !== undefined) ok = site === "same-origin" || site === "none" || isTopLevelPageOpen(req);
    else if (origin !== undefined) {
      const host = originHost(origin);
      const own = [firstValue(req.headers.host), firstValue(req.headers["x-forwarded-host"])].filter(Boolean).map((h) => h.toLowerCase());
      ok = host !== null && own.includes(host);
    }
    if (!ok) {
      res.writeHead(403, { ...NO_STORE, "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "forbidden_origin", message: "请从工作台自身页面发起请求。" }));
      return;
    }
    next();
  };
}

/** 远程模式要装的中间件(按顺序:先口令、再来源);口令不合格当场失败,不留一个没门的公网页面 */
export function remoteAccessMiddlewares(token: string | undefined, opts: { publicUrl?: string | null; verify?: TokenVerifier } = {}): Middleware[] {
  if (!isValidAccessToken(token)) {
    throw new Error("远程模式缺少有效会话签名密钥:请用 scripts/start --remote 启动(或设 VRA_ACCESS_TOKEN,至少 32 位,只含字母、数字、- 和 _)");
  }
  return [createAccessGate(token, { publicUrl: opts.publicUrl, verify: opts.verify }), createRemoteOriginGuard()];
}

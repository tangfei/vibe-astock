import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { isValidAccessToken } from "../orchestrator/src/access_token.ts";
import { ACCOUNT_COOKIE_PREFIX } from "../orchestrator/src/account_cookie.ts";
import { ACCESS_COOKIE } from "../orchestrator/src/brand.ts";

/**
 * 远程访问模式(`scripts/start --remote`)的门,只装在对外的页面服务器上;本机模式与 VRA_LAN 不受影响。
 *
 * 1. 访问口令门:**每个请求**(页面、脚本、`/api`)都要带有效的访问 cookie。
 *    入口有三种,都换成同一种 HttpOnly cookie:
 *    - **主口令**(部署者自己,`--rotate-access` 前一直有效):门上本地比对,过了就是 owner / admin;
 *    - **邀请口令**(2026-12-12 起管理员在系统配置页给内测用户发的):门上问本机 API 的 /access/verify
 *      (注入的 verify,30 秒缓存),过了带上名字与角色 —— 代理把它们变成 x-vra-actor / x-vra-role 头给后端。
 *    - **账户 cookie**(2026-12-12 起,登录页用用户名 + 密码向 /access/account-login 换来,值 acct.*):
 *      门与邀请口令同路问 /access/verify(30 秒缓存),actor = 用户名、角色查表;账户被撤销即不认。
 *    分享链接 `/?access=<口令>` 换成 HttpOnly cookie 后 303 跳回去掉口令的同一地址。
 *    没口令时给一张**登录页**(贴口令或用户名 + 密码换 cookie),不再只是一句「去要链接」。
 *    SameSite=Lax:从聊天软件点开链接(跨站顶层跳转)能带上,别的网站发起的 POST / fetch 带不上。
 * 2. 来源校验:浏览器给了 Sec-Fetch-Site 就按它判(只认 same-origin / none;
 *    例外:从网页聊天 / 邮件点开链接是跨站的**整页打开**,GET/HEAD 且不是 /api 的放行);
 *    没给(明文 http 的老路径)才比 Origin 与 Host / X-Forwarded-Host 的**主机名**。
 *    🔴 不比 http/https:云平台的 HTTPS 在它自己的代理处就解开了,浏览器带的 Origin 是 https,
 *       这里看到的连接是 http;按协议比会把所有写请求拒成 403。不少代理还会把 Host 改成内部地址,
 *       所以有 Sec-Fetch-Site 时不再比主机名。
 */

type Next = (error?: unknown) => void;
export type Middleware = (req: IncomingMessage, res: ServerResponse, next: Next) => void;

export { ACCESS_COOKIE };
export const ACCESS_PARAM = "access";

/** API /access/verify 的回答:actor = "owner" 或用户名字;role 决定后端让不让管用户 / 看刷新账本 */
export interface VerifyResult { ok: true; actor: string; role: "admin" | "member" }

/** 门上注入的验口令函数(vite.config 接本机 API):回 null / 抛错 = 不认 */
export type TokenVerifier = (token: string) => Promise<VerifyResult | null>;

/** 门在请求上贴的身份;代理读它转成 x-vra-actor / x-vra-role 头(名字百分号编码,HTTP 头只认 Latin-1) */
type Identified = IncomingMessage & { vraActor?: string; vraRole?: "admin" | "member" };
export const gateActor = (req: IncomingMessage): string | undefined => (req as Identified).vraActor;
export const gateRole = (req: IncomingMessage): "admin" | "member" | undefined => (req as Identified).vraRole;

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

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

/**
 * 没口令时给的登录页:主口令 / 邀请口令贴上面的表单,用户名 + 密码用下面的表单(点一下切换),
 * 各自打后端 /api/access/login、/api/access/account-login,验过就种 cookie 再重开。
 * 两个表单共用一条 fetch 链路与一个消息区;后端有自己的暴力尝试闸门,门上不再要求先有 cookie。
 */
const LOGIN_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>需要访问链接、邀请口令或账户</title>
<style>body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;color:#1f2328;line-height:1.7}
h1{font-size:22px}form{display:flex;gap:8px;margin:20px 0}input{flex:1;min-width:0;padding:10px 12px;border:1px solid #d0d7de;border-radius:8px;font-size:14px}
button{padding:10px 18px;border:0;border-radius:8px;background:#0969da;color:#fff;font-size:14px;cursor:pointer}button:hover{background:#0860c9}
#vra-msg{min-height:1.7em;color:#57606a;font-size:14px}.hint{color:#57606a;font-size:13px}code{background:#f6f8fa;padding:1px 5px;border-radius:4px}
.linkish{background:none;color:#0969da;padding:0;font-size:13px;text-decoration:underline}.linkish:hover{background:none}</style>
</head><body><h1>需要访问链接、邀请口令或账户</h1>
<p>这个 Vibe AStock 页面只对拿到访问链接的人开放。把部署者发给你的<strong>完整链接里 <code>access=</code> 后面那串</strong>,或单独发给你的<strong>邀请口令</strong>贴进来;部署者给过你<strong>用户名和密码</strong>的话,点下面的「用用户名和密码登录」。</p>
<form id="vra-login"><input id="vra-token" type="password" autocomplete="off" spellcheck="false" placeholder="访问口令 / 邀请口令" aria-label="访问口令"><button type="submit">打开</button></form>
<form id="vra-account-login" hidden><input id="vra-account-user" type="text" autocomplete="username" spellcheck="false" placeholder="用户名" aria-label="用户名"><input id="vra-account-pass" type="password" autocomplete="current-password" placeholder="密码" aria-label="密码"><button type="submit">打开</button></form>
<p><button type="button" id="vra-switch" class="linkish">用用户名和密码登录</button></p>
<p id="vra-msg" role="status"></p>
<p class="hint">以前能打开、现在打不开:多半是部署者换了新链接,请向对方要新的;账户被撤销后,要请部署者在「系统配置 → 用户管理」里重新加一个。</p>
<script>
(function () {
  var m = document.getElementById("vra-msg");
  var tokenForm = document.getElementById("vra-login"), accountForm = document.getElementById("vra-account-login");
  var switchBtn = document.getElementById("vra-switch");
  function show(account) {
    tokenForm.hidden = account;
    accountForm.hidden = !account;
    switchBtn.textContent = account ? "用访问口令 / 邀请口令登录" : "用用户名和密码登录";
    m.textContent = "";
  }
  switchBtn.addEventListener("click", function () { show(accountForm.hidden); });
  function post(url, payload, wrongHint) {
    m.textContent = "验证中…";
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { r: r, b: b }; }); })
      .then(function (x) {
        if (x.r.ok && x.b.ok) { location.reload(); return; }
        m.textContent = x.b.message || (x.r.status === 429 ? "尝试太频繁,请过一分钟再试" : wrongHint);
      })
      .catch(function () { m.textContent = "连不上后台,请让部署者检查一下服务"; });
  }
  tokenForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var t = document.getElementById("vra-token").value.trim();
    if (!t) { m.textContent = "先把口令填上"; return; }
    post("/api/access/login", { token: t }, "口令不对:向部署者要完整链接或邀请口令");
  });
  accountForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var u = document.getElementById("vra-account-user").value.trim();
    var p = document.getElementById("vra-account-pass").value;
    if (!u || !p) { m.textContent = "用户名和密码都要填"; return; }
    post("/api/access/account-login", { username: u, password: p }, "用户名或密码不对");
  });
})();
</script></body></html>`;

function deny(req: IncomingMessage, res: ServerResponse): void {
  if (String(req.url ?? "").startsWith("/api/")) {
    res.writeHead(401, { ...NO_STORE, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "access_required", message: "访问链接无效或已失效:请用部署者发给你的完整链接重新打开页面,或在登录页贴入口令。" }));
    return;
  }
  res.writeHead(401, { ...NO_STORE, "Content-Type": "text/html; charset=utf-8" });
  res.end(LOGIN_HTML);
}

export interface AccessGateOptions {
  /** 部署者给的公网根地址(`--public-url`,经 VRA_PUBLIC_URL 传进来):是 https 就一律给 cookie 加 Secure */
  publicUrl?: string | null;
  maxAgeSec?: number;
  /** 邀请口令的验证(vite.config 接本机 API 的 /access/verify):不注入就只认主口令 */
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

export function createAccessGate(token: string, opts: AccessGateOptions = {}): Middleware {
  if (!isValidAccessToken(token)) throw new Error("远程访问口令不合格:至少 32 位,只能用字母、数字、- 和 _");
  const maxAgeSec = opts.maxAgeSec ?? 30 * 24 * 3600;
  const expected = digest(token);
  /** 显式 `: boolean`:不写的话 TS 5.5+ 会推成类型谓词(`value is string`),后面的 `cookie !== null` 被收窄成 never */
  const matches = (value: string | null): boolean => value !== null && timingSafeEqual(digest(value), expected);
  const verifyTtlMs = opts.verifyTtlMs ?? 30_000;
  /** 邀请口令的验证结果缓存:token → 回答(没验过 / 验不过都缓存,30 秒内同一口令只问一次 API) */
  const verified = new Map<string, { r: VerifyResult | null; at: number }>();

  const checkInvite = async (value: string): Promise<VerifyResult | null> => {
    if (!opts.verify) return null;
    const hit = verified.get(value);
    if (hit && Date.now() - hit.at < verifyTtlMs) return hit.r;
    let r: VerifyResult | null = null;
    try { r = await opts.verify(value); } catch { r = null; }
    const out = r && r.ok ? r : null;
    if (verified.size > 1000) verified.clear();
    verified.set(value, { r: out, at: Date.now() });
    return out;
  };

  /** 门验过后把身份贴在请求上;代理转成 x-vra-actor / x-vra-role 头给后端 */
  const admit = (req: IncomingMessage, actor: string, role: "admin" | "member"): void => {
    const g = req as Identified;
    g.vraActor = actor;
    g.vraRole = role;
  };

  /** 口令换 cookie:303 跳回去掉口令的同一地址(开头多个斜杠收成一个,只跳本站) */
  const exchange = (req: IncomingMessage, res: ServerResponse, url: URL, value: string): void => {
    url.searchParams.delete(ACCESS_PARAM);
    const secure = requestIsHttps(req, opts.publicUrl);
    const location = `/${url.pathname.replace(/^\/+/, "")}${url.search}`;
    res.writeHead(303, {
      ...NO_STORE,
      "Set-Cookie": `${ACCESS_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`,
      Location: location,
    });
    res.end();
  };

  return (req, res, next) => {
    let url: URL;
    try { url = new URL(req.url ?? "/", "http://gate.invalid"); }
    catch { deny(req, res); return; }
    // 登录页的表单直接 POST 后端换 cookie(后端有自己的暴力尝试闸门):不要求先有 cookie。
    // 两个入口:口令(/access/login)与账户用户名 + 密码(/access/account-login)
    const method = String(req.method ?? "GET").toUpperCase();
    if (method === "POST" && (url.pathname === "/api/access/login" || url.pathname === "/api/access/account-login")) { next(); return; }
    if (url.searchParams.has(ACCESS_PARAM)) {
      const value = String(url.searchParams.get(ACCESS_PARAM) ?? "");
      if (matches(url.searchParams.get(ACCESS_PARAM))) { exchange(req, res, url, token); return; }
      // 邀请口令:问 API(30 秒缓存);合格才换 cookie —— 值先过字符集检查,拼进 Set-Cookie 没有注入面
      if (opts.verify && isValidAccessToken(value)) {
        return checkInvite(value).then((r) => {
          if (r) { admit(req, r.actor, r.role); exchange(req, res, url, value); }
          else deny(req, res);
        }).catch(() => deny(req, res));
      }
      deny(req, res);
      return;
    }
    const cookie = cookieValue(req, ACCESS_COOKIE);
    if (matches(cookie)) { admit(req, "owner", "admin"); next(); return; }
    // 邀请口令或账户 cookie(acct.*):问 API(30 秒缓存);账户的 actor = 用户名、角色查表
    if (opts.verify && cookie !== null && (cookie.startsWith(ACCOUNT_COOKIE_PREFIX) || isValidAccessToken(cookie))) {
      return checkInvite(cookie).then((r) => {
        if (r) { admit(req, r.actor, r.role); next(); }
        else deny(req, res);
      }).catch(() => deny(req, res));
    }
    deny(req, res);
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
    throw new Error("远程访问模式缺少有效的访问口令:请用 scripts/start --remote 启动(或设 VRA_ACCESS_TOKEN,至少 32 位,只能用字母、数字、- 和 _)");
  }
  return [createAccessGate(token, { publicUrl: opts.publicUrl, verify: opts.verify }), createRemoteOriginGuard()];
}

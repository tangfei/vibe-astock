import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { preview, resolveConfig } from "vite";

import { ACCESS_COOKIE, createAccessGate, createRemoteOriginGuard, gateActor, gateRole, requestIsHttps, type Middleware, type TokenVerifier } from "../remote-access.ts";
import { API_PORT, UI_PORT } from "../src/verticals/finance/lib/brand.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TOKEN = "remote-access-test-token-0123456789abcdef";
const SESSION = "acct.fixture.1999999999.signature";

interface RawReply { status: number; headers: http.IncomingHttpHeaders; body: string }

/** 用原始 http 发请求:fetch 不让改 Host,也会先把路径规范化,测不到代理与跳转的真实情形 */
function raw(port: number, opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: opts.method ?? "GET", path: opts.path, headers: opts.headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/** 不起服务器,直接把一个假请求过一道中间件:记下状态码、响应头、是否放行到下一步;
    门验邀请口令时是异步放行的,`done` 等它落定,`req` 用来断言门贴的身份 */
function pass(mw: Middleware, req: { method?: string; url?: string; headers?: Record<string, string> }) {
  const out = { status: 0, headers: {} as Record<string, unknown>, passed: false, done: Promise.resolve() as Promise<unknown>, req: undefined as undefined | http.IncomingMessage };
  const res = { writeHead(status: number, headers: Record<string, unknown>) { out.status = status; out.headers = headers; return res; }, end() {} };
  const r = { method: "GET", url: "/", ...req, headers: req.headers ?? {} } as unknown as http.IncomingMessage;
  out.req = r;
  const ret = mw(r, res as unknown as http.ServerResponse, () => { out.passed = true; }) as unknown;
  if (ret instanceof Promise) out.done = ret;
  return out;
}

const fakeReq = (headers: Record<string, string>) => ({ headers }) as unknown as http.IncomingMessage;

function withEnv(vars: Record<string, string | undefined>): () => void {
  const previous = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  return () => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
}

test("only administrator-created account sessions pass the gate; token links are rejected", async () => {
  const verify: TokenVerifier = async (value) => value === SESSION ? { ok: true, actor: "member", role: "member" } : null;
  const gate = createAccessGate(TOKEN, { verify });
  for (const req of [{}, { url: `/?access=${TOKEN}` }, { headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}` } }, { method: "POST", url: "/api/access/login" }]) {
    const result = pass(gate, req); await result.done;
    assert.equal(result.status, 401); assert.equal(result.passed, false);
  }
  const account = pass(gate, { headers: { cookie: `${ACCESS_COOKIE}=${SESSION}` } }); await account.done;
  assert.equal(account.passed, true); assert.equal(gateActor(account.req!), "member"); assert.equal(gateRole(account.req!), "member");
  const login = pass(gate, { method: "POST", url: "/api/access/account-login" });
  assert.equal(login.passed, true);
});

test("production proxy permits account login, removes forged identity and rejects retired links", async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "vra-account-preview-"));
  fs.writeFileSync(path.join(outDir, "index.html"), "<!doctype html><title>fixture</title>authenticated-app");
  let forwarded: http.IncomingHttpHeaders = {};
  const target = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/access/verify") {
      let body = ""; req.on("data", (value) => { body += value; });
      req.on("end", () => res.end(JSON.stringify(JSON.parse(body).token === SESSION ? { ok: true, actor: "member", role: "member" } : { ok: false })));
      return;
    }
    forwarded = req.headers; res.end(JSON.stringify({ ok: true }));
  });
  target.listen(0, "127.0.0.1"); await once(target, "listening");
  const targetPort = (target.address() as { port: number }).port;
  const restore = withEnv({ VRA_REMOTE: "1", VRA_ACCESS_TOKEN: TOKEN, VRA_API_TOKEN: "fixture-api-bearer-token", VRA_API_PORT: String(targetPort), VRA_LAN: undefined, VRA_PUBLIC_URL: "https://fixture.example" });
  const server = await preview({ root: ROOT, logLevel: "silent", build: { outDir }, preview: { host: "127.0.0.1", port: 0, strictPort: false, proxy: { "/api": { target: `http://127.0.0.1:${targetPort}` } } } });
  try {
    const port = (server.httpServer.address() as { port: number }).port;
    const page = await raw(port, { path: "/" });
    assert.equal(page.status, 401); assert.match(page.body, /向阳而行|登录工作台/); assert.match(page.body, /vra-account-login/);
    assert.doesNotMatch(page.body, /邀请码|邀请口令|vra-token|vra-login|其他登录方式/);
    const old = await raw(port, { path: `/?access=${TOKEN}` }); assert.equal(old.status, 401); assert.equal(old.headers["set-cookie"], undefined);
    assert.equal((await raw(port, { path: "/", headers: { Cookie: `${ACCESS_COOKIE}=${TOKEN}` } })).status, 401);
    assert.equal((await raw(port, { path: "/", headers: { Cookie: `${ACCESS_COOKIE}=${SESSION}` } })).status, 200);
    const result = await raw(port, { method: "POST", path: "/api/probe", headers: { Cookie: `${ACCESS_COOKIE}=${SESSION}`, "Content-Type": "application/json", "x-vra-actor": "owner", "x-vra-role": "admin" }, body: "{}" });
    assert.equal(result.status, 200); assert.equal(forwarded["x-vra-role"], "member"); assert.equal(forwarded["x-vra-actor"], "member"); assert.equal(forwarded.cookie, undefined); assert.equal(forwarded["x-forwarded-proto"], "https");
    assert.equal((await raw(port, { method: "POST", path: "/api/access/account-login", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 200);
    assert.equal((await raw(port, { method: "POST", path: "/api/access/login", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
  } finally { await server.close(); target.closeAllConnections(); await new Promise<void>((resolve) => target.close(() => resolve())); restore(); fs.rmSync(outDir, { recursive: true, force: true }); }
});

test("访问 cookie 的 Secure:部署者给了 https 公网地址、代理标了 https、或浏览器带 Fetch Metadata 访问非本机地址才加", () => {
  const yes: [Record<string, string>, string | null][] = [
    [{}, "https://abc.platform.example"],
    [{ "x-forwarded-proto": "https" }, null],
    [{ "x-forwarded-proto": "https, http" }, null],
    [{ forwarded: "for=203.0.113.9;proto=https;host=abc.platform.example" }, null],
    [{ forwarded: 'for="[2001:db8::1]";proto="https"' }, null],
    [{ "x-forwarded-ssl": "on" }, null],
    // 浏览器只对 https 与本机地址发 Sec-Fetch-*:带了、又不是本机 ⇒ 用户走的是 https
    [{ "sec-fetch-site": "none", host: "abc.platform.example" }, null],
    [{ "sec-fetch-mode": "navigate", host: "abc.platform.example:443" }, null],
    // 代理把 Host 改成了内部地址,但 X-Forwarded-Host 是浏览器看到的那个
    [{ "sec-fetch-site": "cross-site", host: "127.0.0.1:5930", "x-forwarded-host": "abc.platform.example" }, null],
  ];
  for (const [headers, publicUrl] of yes) assert.equal(requestIsHttps(fakeReq(headers), publicUrl), true, JSON.stringify({ headers, publicUrl }));
  const no: [Record<string, string>, string | null][] = [
    [{ host: "1.2.3.4:5930" }, null],                                   // 明文 http 直连:浏览器不发 Sec-Fetch-*
    [{ host: "1.2.3.4:5930" }, "http://1.2.3.4:5930"],
    [{ "x-forwarded-proto": "http" }, null],
    [{ forwarded: "for=203.0.113.9;proto=http" }, null],
    [{ forwarded: "for=203.0.113.9;host=proto-https.example" }, null],
    [{ forwarded: "for=203.0.113.9;xproto=https" }, null],              // 只认名字正好是 proto 的那一项
    [{ "x-forwarded-ssl": "off" }, null],
    // 本机打开(SSH 隧道、本机浏览器):浏览器照样带 Sec-Fetch-*,但这是明文 http
    [{ "sec-fetch-site": "none", host: "127.0.0.1:5930" }, null],
    [{ "sec-fetch-site": "none", host: "localhost:5930" }, null],
    [{ "sec-fetch-site": "none", host: "LOCALHOST" }, null],
    [{ "sec-fetch-site": "none", host: "vr.localhost:5930" }, null],
    [{ "sec-fetch-site": "none", host: "[::1]:5930" }, null],
    [{ "sec-fetch-site": "none" }, null],
  ];
  for (const [headers, publicUrl] of no) assert.equal(requestIsHttps(fakeReq(headers), publicUrl), false, JSON.stringify({ headers, publicUrl }));


});

test("来源校验:从聊天 / 邮件点开链接(跨站整页打开)能进页面;跨站的接口、写请求、iframe、脚本照样拒", () => {
  const guard = createRemoteOriginGuard();
  const nav = (site: string, extra: Record<string, string> = {}) =>
    ({ "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", ...extra });
  const allowed: Parameters<typeof pass>[1][] = [
    { url: "/", headers: nav("cross-site") },
    { url: "/research/abc?x=1", headers: nav("cross-site") },
    { method: "HEAD", url: "/", headers: nav("cross-site") },
    { url: "/", headers: nav("same-site") },
    { url: "/", headers: nav("none") },
    { url: "/assets/app.js", headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" } },
  ];
  for (const req of allowed) assert.equal(pass(guard, req).passed, true, JSON.stringify(req));
  const denied: Parameters<typeof pass>[1][] = [
    { url: "/api/health", headers: nav("cross-site") },               // 接口不因为「整页打开」就放行
    { url: "/apix", headers: nav("cross-site") },                     // 与代理同口径:/api 开头的都会转给后端
    { method: "POST", url: "/", headers: nav("cross-site") },         // 跨站表单提交
    { url: "/", headers: nav("cross-site", { "sec-fetch-dest": "iframe" }) },   // 嵌进别人的页面(点击劫持)
    { url: "/", headers: nav("cross-site", { "sec-fetch-mode": "no-cors" }) },
    { url: "/assets/app.js", headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" } },
    { method: "POST", url: "/api/probe", headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" } },
  ];
  for (const req of denied) {
    const out = pass(guard, req);
    assert.equal(out.passed, false, JSON.stringify(req));
    assert.equal(out.status, 403, JSON.stringify(req));
  }
});

test("远程访问配置:只有带合格口令时才对外,放行任意 Host;本机模式的 preview 仍只听回环", async () => {
  let restore = withEnv({ VRA_REMOTE: "1", VRA_ACCESS_TOKEN: TOKEN });
  try {
    const remote = await resolveConfig({ root: ROOT, logLevel: "silent" }, "serve", "production", "production", true);
    assert.equal(remote.preview.host, "0.0.0.0");
    assert.equal(remote.preview.allowedHosts, true);
    assert.equal(remote.preview.port, UI_PORT);
    assert.equal(remote.preview.strictPort, true);
  } finally { restore(); }

  for (const bad of [undefined, "short", `${"a".repeat(40)};Path=/`]) {
    restore = withEnv({ VRA_REMOTE: "1", VRA_ACCESS_TOKEN: bad });
    try {
      await assert.rejects(resolveConfig({ root: ROOT, logLevel: "silent" }, "serve", "production", "production", true),
        /会话签名密钥/, `无有效签名密钥 ${JSON.stringify(bad)} 不能启动公网页面`);
    } finally { restore(); }
  }

  restore = withEnv({ VRA_REMOTE: undefined, VRA_ACCESS_TOKEN: undefined });
  try {
    const local = await resolveConfig({ root: ROOT, logLevel: "silent" }, "serve", "production", "production", true);
    assert.equal(local.preview.host, "127.0.0.1");
    assert.notEqual(local.preview.allowedHosts, true);
  } finally { restore(); }
});

test("端口:启动器选好的端口经 VRA_UI_PORT / VRA_API_PORT 传进来,开发服务器、preview、/api 转发都跟着用;没给是 brand.ts 的默认端口;乱填直接报错", async () => {
  let restore = withEnv({ VRA_REMOTE: undefined, VRA_ACCESS_TOKEN: undefined, VRA_LAN: undefined, VRA_UI_PORT: "5931", VRA_API_PORT: "8766" });
  try {
    for (const command of ["serve", "build"] as const) {
      const config = await resolveConfig({ root: ROOT, logLevel: "silent" }, command, "development", "development", command === "build");
      assert.equal(config.server.port, 5931);
      assert.equal(config.preview.port, 5931);
      assert.equal(config.server.strictPort, true, "启动器打开的就是这个端口:被抢了要明确失败,不能静默漂走");
      const proxy = config.server.proxy?.["/api"];
      assert.ok(proxy && typeof proxy === "object");
      assert.equal(proxy.target, "http://127.0.0.1:8766");
    }
  } finally { restore(); }
  restore = withEnv({ VRA_REMOTE: undefined, VRA_ACCESS_TOKEN: undefined, VRA_UI_PORT: undefined, VRA_API_PORT: undefined });
  try {
    const config = await resolveConfig({ root: ROOT, logLevel: "silent" }, "serve", "development", "development", false);
    assert.equal(config.server.port, UI_PORT);
    const proxy = config.server.proxy?.["/api"];
    assert.ok(proxy && typeof proxy === "object");
    assert.equal(proxy.target, `http://127.0.0.1:${API_PORT}`);
  } finally { restore(); }
  for (const bad of ["0", "70000", "59x"]) {
    restore = withEnv({ VRA_REMOTE: undefined, VRA_ACCESS_TOKEN: undefined, VRA_UI_PORT: bad, VRA_API_PORT: undefined });
    try {
      await assert.rejects(resolveConfig({ root: ROOT, logLevel: "silent" }, "serve", "development", "development", false),
        /VRA_UI_PORT 要填 1–65535/, bad);
    } finally { restore(); }
  }
});

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { test } from "node:test";
import { startupServicesReady } from "../src/startup.ts";

test("remote account-only login remains ready without a browser session or master cookie", async () => {
  let apiStatus = 200, uiStatus = 401;
  const api = createServer((req, res) => {
    assert.equal(req.url, "/health");
    assert.equal(req.headers.authorization, "Bearer fixture-api-token");
    res.writeHead(apiStatus); res.end("{}");
  });
  const uiRequests: IncomingMessage[] = [];
  const ui = createServer((req: IncomingMessage, res: ServerResponse) => {
    uiRequests.push(req);
    res.writeHead(uiStatus, { "Content-Type": "text/html" }); res.end("<html>Login</html>");
  });
  for (const server of [api, ui]) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = (server: typeof api) => `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const closedApiBase = base(api);
  const access = { token: "fixture-signing-key-01234567890123456789", source: "file" as const, file: "unused" };
  try {
    assert.equal(await startupServicesReady(base(api), base(ui), "fixture-api-token", access), true);
    assert.equal(uiRequests[0]!.headers.cookie, undefined, "signing keys must not be sent as login cookies");
    assert.equal(await startupServicesReady(base(api), base(ui), "fixture-api-token", null), false, "local UI still requires success");
    uiStatus = 200;
    assert.equal(await startupServicesReady(base(api), base(ui), "fixture-api-token", null), true);
    for (const status of [403, 404, 500, 502]) {
      uiStatus = status;
      assert.equal(await startupServicesReady(base(api), base(ui), "fixture-api-token", access), false);
    }
    uiStatus = 401; apiStatus = 401;
    assert.equal(await startupServicesReady(base(api), base(ui), "fixture-api-token", access), false, "API authorization failure is never ready");
    apiStatus = 503;
    assert.equal(await startupServicesReady(base(api), base(ui), "fixture-api-token", access), false);
    assert.equal(await startupServicesReady(base(api), base(ui), "", access), false);
  } finally {
    for (const server of [api, ui]) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  }
  assert.equal(await startupServicesReady(closedApiBase, "http://127.0.0.1:1", "fixture-api-token", access), false);
});

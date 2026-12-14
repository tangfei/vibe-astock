import assert from "node:assert/strict";
import test from "node:test";
import { clearChunkRetryFlag, lazyRoute } from "../src/core/lib/lazy-route.ts";

/** lazyRoute 读 sessionStorage / window.location / console —— 给 Node 垫内存 shim,测完拆掉 */
function withBrowserShim<T>(fn: (env: { reloads: () => number; store: Map<string, string>; logged: unknown[] }) => Promise<T>): Promise<T> {
  const store = new Map<string, string>();
  let reloads = 0;
  const logged: unknown[] = [];
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true, writable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true, writable: true,
    value: { location: { reload: () => { reloads++; } } },
  });
  const origError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  return fn({ reloads: () => reloads, store, logged })
    .finally(() => {
      console.error = origError;
      delete (globalThis as Record<string, unknown>).sessionStorage;
      delete (globalThis as Record<string, unknown>).window;
    });
}

test("chunk 加载失败:自动重载一次并在控制台留痕;同标签页第二次失败只抛,不循环", async () => {
  await withBrowserShim(async (env) => {
    const boom = () => lazyRoute(async () => { throw new Error("Failed to fetch dynamically imported module"); });
    await assert.rejects(boom(), /Failed to fetch dynamically imported module/);
    assert.equal(env.reloads(), 1, "第一次失败自动重载一次");
    assert.equal(env.store.get("vra-chunk-retry"), "1", "重载标记落 sessionStorage(每标签页一份)");
    assert.equal(env.logged.length, 1, "控制台留一条诊断,页面不回显");
    await assert.rejects(boom(), /Failed to fetch dynamically imported module/);
    assert.equal(env.reloads(), 1, "已经重载过一次:不再重载,抛给路由错误页");
  });
});

test("clearChunkRetryFlag 清掉标记:启动成功后再摔还能自动重载一次", async () => {
  await withBrowserShim(async (env) => {
    const boom = () => lazyRoute(async () => { throw new Error("module load failed"); });
    await assert.rejects(boom());
    assert.equal(env.reloads(), 1);
    clearChunkRetryFlag();
    assert.equal(env.store.has("vra-chunk-retry"), false, "启动成功清标记");
    await assert.rejects(boom());
    assert.equal(env.reloads(), 2, "清掉之后下次失败还能重载一次");
  });
});

test("加载成功原样返回,不碰存储也不重载", async () => {
  await withBrowserShim(async (env) => {
    const mod = { Component: () => null };
    assert.equal(await lazyRoute(async () => mod), mod);
    assert.equal(env.reloads(), 0);
    assert.equal(env.store.size, 0);
    assert.equal(env.logged.length, 0);
  });
});
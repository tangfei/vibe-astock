import { scopedStorage } from "./core/userStorage";

async function boot() {
  const response = await fetch("/api/access/me", { cache: "no-store" });
  if (!response.ok) throw new Error("无法确认登录身份，请刷新后重新登录");
  const me = await response.json() as { spaceId?: string; actor: string; legacy?: boolean };
  const id = me.spaceId ?? "owner";
  // Other tabs must discard the previous user's visible content as well as caches.
  try {
    const nativeStorage = window.localStorage;
    const activeKey = "vra.active-space";
    nativeStorage.setItem(activeKey, id);
    window.addEventListener("storage", (event) => {
      if (event.key === activeKey && event.newValue !== id) {
        document.body.replaceChildren(document.createTextNode("登录状态已变化，正在重新登录…"));
        window.location.replace("/");
      }
    });
    window.addEventListener("vra:logout", () => nativeStorage.setItem(activeKey, `signed-out-${Date.now()}`));
  } catch { /* Browser storage policy may disable cross-tab notifications. */ }
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try { const scoped = scopedStorage(window[name], id, me.legacy === true || id === "owner"); Object.defineProperty(window, name, { configurable: true, value: scoped }); }
    catch { /* Storage may be disabled; existing storage guards report this. */ }
  }
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
      headers.set("x-vra-space-id", id);
      return originalFetch(input, { ...init, headers });
    }
    return originalFetch(input, init);
  };
  // A tested installation model is an explicit source, with no browser-side secret.
  try {
    const current = localStorage.getItem("vr-llm");
    const oldSeed = current && /selfhosted/.test(current) && /127\.0\.0\.1|localhost/.test(current);
    if (!current || oldSeed) {
      const r = await fetch("/api/runtime-default");
      if (r.ok) {
        const { source } = await r.json() as { source: { provider: string; model: string } };
        localStorage.setItem("vr-llm", JSON.stringify({ schemaVersion: 2, source: { ...source, apiKey: "", baseURL: "" } }));
      }
    }
  } catch { /* The AI settings page remains available when the default is offline. */ }
  await import("./main");
}

void boot().catch((e: unknown) => {
  const root = document.getElementById("root");
  if (root) { root.textContent = e instanceof Error ? e.message : "页面初始化失败，请刷新重试"; root.setAttribute("role", "alert"); }
});

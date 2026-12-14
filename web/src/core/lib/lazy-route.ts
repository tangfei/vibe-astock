/**
 * 路由懒加载的恢复层。
 *
 * 每次重新打包,chunk 的哈希全换:开着的标签页手里还是旧 index.html,点进一个懒加载路由
 * 就去 fetch 旧哈希的 chunk —— 404,动态 import 抛错,路由落到 RouteErrorPage。
 * 部署频繁的时候这一摔非常常见;慢网络下大 chunk 拉超时也是同一条路。
 *
 * 这里在 import 失败时**自动重载一次**:index.html 是 no-cache,重载拿到新 HTML、
 * 新哈希,基本一下就恢复。重载标记放 sessionStorage(每个标签页一份,启动成功后清掉):
 * 重载之后还失败(服务真down 了)就抛出去,让错误页说话,不循环摔。
 */
const RETRY_KEY = "vra-chunk-retry";

/** 启动走到这里 = HTML 与入口 bundle 是当前版本;清掉标记,下次再摔还能自动重载一次 */
export function clearChunkRetryFlag(): void {
  try { sessionStorage.removeItem(RETRY_KEY); } catch { /* 存储被禁:不自动重载,错误页兜底 */ }
}

/** 包一层 react-router 的 lazy():加载失败先自动重载一次,再不行才抛给路由错误页 */
export async function lazyRoute<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    // 错误正文不上页面(路由错误页刻意不回显),但控制台留一条:下次能认出是哪个模块、什么错
    console.error("[router] 页面模块加载失败:", error);
    if (typeof window === "undefined") throw error;
    let canReload = false;
    try {
      canReload = !sessionStorage.getItem(RETRY_KEY);
      if (canReload) sessionStorage.setItem(RETRY_KEY, "1");
    } catch { /* 隐私模式等:不自动重载 */ }
    if (canReload) window.location.reload();
    throw error;
  }
}
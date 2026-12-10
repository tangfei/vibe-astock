// 测试自建 vite server 时的渲染入口:createElement / renderToStaticMarkup 也从组件所在的同一张 SSR 图里拿。
// 组件是 server.ssrLoadModule 装进图里的,渲染器若用测试进程自己 import 的 react,Windows 上盘符大小写
// 会把 react 拆成两个实例(file:///C:/… vs file:///c:/…),渲染器设的 hook dispatcher 和组件读的不是同一份,
// 直接 invalid-hook-call。ssr-bridge.ts 被装进同一张图,和组件同源,大小写怎么变都拆不开。
import { fileURLToPath } from "node:url";

const BRIDGE = fileURLToPath(new URL("./ssr-bridge.ts", import.meta.url));

export interface GraphRenderer {
  createElement(component: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): any;
  renderToStaticMarkup(el: unknown): string;
}

/** server 只需要有 ssrLoadModule(vite 的 server 都满足) */
export async function graphRenderer(server: { ssrLoadModule(path: string): Promise<Record<string, any>> }): Promise<GraphRenderer> {
  const bridge = await server.ssrLoadModule(BRIDGE);
  const createElement = bridge.React?.createElement;
  const renderToStaticMarkup = bridge.ReactDOMServer?.renderToStaticMarkup ?? bridge.ReactDOMServer?.default?.renderToStaticMarkup;
  if (typeof createElement !== "function" || typeof renderToStaticMarkup !== "function") {
    throw new Error("ssr-bridge 没给出 createElement / renderToStaticMarkup:SSR 图里没解析出 react / react-dom");
  }
  return { createElement, renderToStaticMarkup };
}
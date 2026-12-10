// 界面行为测试的公共件：用 vite 的 SSR 把 .tsx 组件真正渲染成 HTML，再断言用户看得到什么。
// 只渲染首屏：useEffect 不会跑。要测「拿到数据以后」的样子，就把数据当 props 传给展示组件。
import { fileURLToPath } from "node:url";
import type { ComponentType } from "react";
import { createServer } from "vite";
import { graphRenderer } from "./ssr.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
// react-router 要和组件用同一份实例，否则 MemoryRouter 里的 Link 会报「不在路由里」
const SSR = { ssr: { noExternal: ["react-router-dom", "react-router"], resolve: { conditions: ["module-sync", "node", "import", "development"] } } };

export interface Renderer {
  /** 按 web 根目录下的路径加载模块，如 "/src/verticals/finance/components/BacktestCharts.tsx" */
  load(path: string): Promise<Record<string, any>>;
  /** 把组件渲染成静态 HTML */
  html<P extends object>(component: ComponentType<P>, props: P): string;
}

export async function withRenderer<T>(fn: (r: Renderer) => Promise<T>): Promise<T> {
  const server = await createServer({ root: ROOT, logLevel: "error", appType: "custom", server: { middlewareMode: true, hmr: false }, ...SSR });
  try {
    // 渲染器和组件都从同一张 vite SSR 图里拿 react(见 helpers/ssr.ts 与 ssr-bridge.ts):
    // Windows 盘符大小写会把 react 拆成两份,渲染器设的 dispatcher 和组件读的不是同一份,hook 全炸。同源之后大小写怎么变都不影响。
    const { createElement, renderToStaticMarkup } = await graphRenderer(server);
    return await fn({
      load: (path) => server.ssrLoadModule(path),
      html: (component, props) => renderToStaticMarkup(createElement(component as ComponentType<object>, props)),
    });
  } finally {
    await server.close();
  }
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#x27;": "'", "&nbsp;": " " };

/** HTML 里用户看得到的文字：去掉标签、还原转义、合并空白。断言文案用它，不受标签拆分和换行影响 */
export function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&(amp|lt|gt|quot|#x27|nbsp);/g, (m) => ENTITIES[m] ?? m).replace(/\s+/g, " ").trim();
}

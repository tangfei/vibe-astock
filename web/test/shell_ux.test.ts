// 外壳层首帧测试(2026-12-12):系统配置默认页、侧栏一级行的开 / 关首帧。
// 只渲染首帧(useEffect 不跑):行点击的「开 / 关」切换语义在 workspace_visual.test.ts 钉源码,
// 这里断言用户第一眼看得到什么 —— 设置落在哪张页、哪一组的二级是展开的。
import assert from "node:assert/strict";
import { createElement } from "react";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";

test("系统配置默认进品牌与外观:族卡首帧就在;没接 AI 时首次使用卡顶在两张页之上", async () => {
  await withRenderer(async (r) => {
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { Settings } = await r.load("/src/verticals/finance/pages/Settings.tsx");
    // Settings 里 useAiPage 要 provider(线上由 Layout 挂),这里自己垫一个
    const Wrap = () => createElement(AiPageProvider, {}, createElement(Settings));
    const html = r.html(Wrap, {});
    const text = textOf(html);

    assert.ok(text.includes("品牌与外观"), "品牌与外观分页在");
    // 「风格族」是 radiogroup 的 aria-label、不进可见文字;可见的是族名和族说明
    assert.ok(text.includes("墨夜") && text.includes("一族"), "品牌与外观的正文(族卡)默认就展开");
    assert.ok(!text.includes("一、连接 AI"), "接入 AI 的表单默认不展开");
    const at = html.indexOf('aria-pressed="true"');
    assert.ok(at >= 0, "分页条有一个按下的档");
    const seg = html.slice(at, html.indexOf("</button>", at));
    assert.ok(seg.includes("品牌与外观"), `按下的是品牌与外观,实际段:${seg.slice(0, 60)}`);
    // Node 没有 localStorage → configured=false → 首次使用卡在默认页上也看得见,入门不被默认页藏住
    assert.ok(text.includes("先连接 AI"), "没接 AI 时首次使用卡顶在品牌与外观页之上");
  });
});

test("侧栏首帧:当前页所在组展开、别组收起,二级只在展开的组里可见", async () => {
  await withRenderer(async (r) => {
    const { createMemoryRouter, RouterProvider } = await r.load("/test/helpers/router-ssr.ts");
    const { Layout } = await r.load("/src/verticals/finance/components/layout/Layout.tsx");
    // Layout 用 useNavigation,要 data router(线上是 createBrowserRouter)
    const Wrap = ({ route }: { route: string }) =>
      createElement(RouterProvider, {
        router: createMemoryRouter([{ path: "*", element: createElement(Layout) }], { initialEntries: [route] }),
      });

    const onWatch = textOf(r.html(Wrap, { route: "/watch" }));
    assert.ok(onWatch.includes("实时动态") && onWatch.includes("竞价与盘中"), "/watch 上盯盘默认展开");
    assert.ok(!onWatch.includes("量化研究"), "研究工具默认收起,量化研究看不见");
    assert.ok(!onWatch.includes("情绪复盘"), "复盘默认收起");

    const onQuant = textOf(r.html(Wrap, { route: "/quant" }));
    assert.ok(onQuant.includes("量化研究") && onQuant.includes("策略筛选"), "/quant 上研究工具默认展开");
    assert.ok(!onQuant.includes("竞价与盘中"), "盯盘收起,它的二级看不见");
  });
});
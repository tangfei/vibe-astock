import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("保留全部路由，但非首屏业务按需加载并保留加载/错误反馈", () => {
  const source = readFileSync(new URL("../src/verticals/finance/router.tsx", import.meta.url), "utf8");
  const paths = [...source.matchAll(/path: "([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(paths, ["/", "/watch", "/watch/intraday", "/watch/map", "/watch/ai-research", "/watch/:tab", "/shortline", "/shortline/:tab", "/journal", "/journal/:tab", "/daily-review", "/intel", "/intel/:tab", "/signals", "/signals/:tab", "/sectors", "/sectors/:key", "/candidates", "/strategy-screen", "/quant", "/quant/:tab", "/tpo", "/my-stocks", "/calendar", "/backtest", "/research", "/debate", "/my-reports", "/notes", "/shared", "/users", "/inbox", "/settings",
    "/stock-data", "/watchlist", "/portfolio"]);
  // 23 → 24:盯盘的分页条多了资金流向 / 市场云图,走一条 /watch/:tab(和 /shortline/:tab 同款)。
  // 24 → 26:量化研究(2026-12-11)进研究工具组,两个分页(拥挤与趋同 / 资金与杠杆动向)走 /quant + /quant/:tab,同款分页约定。
  // 26 → 28:同一天两条 —— 市场云图(2026-12-12)进盯盘侧栏,/watch/map 静态路由单独一页(不再占 Watch 的分页条);
  // 四度空间(2026-12-12)进研究工具组末位,一条 /tpo —— 范围 / 指数 / 代码 / 档位 / 日子走查询参数,不占路由。
  // 每条路由各带一个 `lazy: () => lazyRoute(...)`,所以计数跟着地址走 —— 守的是「业务页不许改成静态 import」。
  // lazyRoute(core/lib/lazy-route)只是给动态 import 包了「摔一次自动重载」的恢复层,懒加载本身没变。
  // 🔴 不写成 /quant/crowding、/quant/flows 两条静态地址:静态路由要么在侧栏里、要么是明示的旧地址跳转,
  // 否则 orchestrator/test/ui_boundary.test.ts 判它「有路由没导航(永远点不到)」;进侧栏就要连 README 栏目表和首页目录一起改。
  assert.equal((source.match(/lazy: \(\) => lazyRoute\(/g) ?? []).length, 31);
  // 盯盘三条地址(实时动态 / 竞价与盘中 / 分页 :tab 里的 flow)共用 Watch 一个页组件,分页由 pathname 推导;
  // 市场云图 2026-12-12 起单独一页(MarketMapPage),不再挂 Watch 下
  assert.equal((source.match(/Component: \(await import\("@\/pages\/Watch"\)\)\.Watch/g) ?? []).length, 3);
  // 旧地址都还能打开：跳到新页面对应的分页，原来的查询参数照带
  assert.match(source, /path: "\/stock-data", element: <Moved to="\/research" \/>/);
  assert.match(source, /path: "\/watchlist", element: <Moved to="\/my-stocks" tab="watch" \/>/);
  assert.match(source, /path: "\/portfolio", element: <Moved to="\/my-stocks" tab="hold" \/>/);
  // 多空辩论 10-09 又回到单独一页（研究工具下）；个股页旧的 ?tab=debate 由个股页自己跳过去
  assert.match(source, /path: "\/debate", lazy: \(\) => lazyRoute\(async \(\) => \(\{ Component: \(await import\("@\/pages\/Debate"\)\)\.DebatePage \}\)\)/);
  assert.doesNotMatch(source, /<Moved to="\/research" tab="debate"/);
  assert.doesNotMatch(source, /^import .* from "@\/pages\/(?!Home|Settings)/m);
  assert.match(source, /hydrateFallbackElement:/);
  assert.match(source, /errorElement: <RouteErrorPage/);
});

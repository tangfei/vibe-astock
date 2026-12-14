import { createBrowserRouter, Navigate, useLocation } from "react-router-dom";
import { RouteErrorPage } from "../../core/components/RouteErrorPage";
import { lazyRoute } from "../../core/lib/lazy-route";
import { Layout } from "@/components/layout/Layout";
import { Home } from "@/pages/Home";
import { Settings } from "@/pages/Settings";
import { movedUrl } from "@/lib/nav";

/** 搬了家的旧地址（收藏的书签、旧提醒里的链接）：带着原来的查询参数跳到新页面 */
function Moved({ to, tab }: { to: string; tab?: string }) {
  const { search, hash } = useLocation();
  return <Navigate replace to={movedUrl(to, search, hash, tab)} />;
}

export const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <RouteErrorPage />,
    hydrateFallbackElement: <p role="status" className="p-6 text-sm text-muted-foreground">正在打开研究工作台…</p>,
    children: [
      { path: "/", element: <Home /> },
      { path: "/watch", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Watch")).Watch })), },
      // 竞价与盘中在侧栏、README 栏目表、首页目录里都是单独一项,地址写死(静态路由,侧栏和首页目录都认得出它)。
      // 资金流向是页面里的分页,不占侧栏(nav.ts 的规矩:页面里的小分类只在页面里切),
      // 所以走 /watch/:tab —— 和 /shortline/:tab、/journal/:tab、/intel/:tab 同款,不必跟着进侧栏和 README 栏目表。
      { path: "/watch/intraday", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Watch")).Watch })), },
      // 市场云图进侧栏(2026-12-12 Simon:盯盘模块下单独一条菜单链接)⇒ 静态路由,
      // 不再走 /watch/:tab 的分页;README 栏目表与首页目录跟着登记。
      { path: "/watch/map", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/MarketMap")).MarketMapPage })), },
      { path: "/watch/ai-research", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/AiResearch")).AiResearch })), },
      { path: "/watch/:tab", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Watch")).Watch })), },
      { path: "/shortline", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Shortline")).Shortline })), },
      { path: "/shortline/:tab", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Shortline")).Shortline })), },
      { path: "/journal", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Journal")).Journal })), },
      { path: "/journal/:tab", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Journal")).Journal })), },
      { path: "/daily-review", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/DailyReview")).DailyReview })), },
      { path: "/intel", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Intel")).Intel })), },
      { path: "/intel/:tab", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Intel")).Intel })), },
      { path: "/signals", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Signals")).Signals })), },
      { path: "/signals/:tab", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Signals")).Signals })), },
      { path: "/sectors", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Sectors")).Sectors })), },
      { path: "/sectors/:key", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/SectorDetail")).SectorDetail })), },
      { path: "/candidates", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Candidates")).Candidates })), },
      { path: "/strategy-screen", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/StrategyScreen")).StrategyScreen })), },
      // 量化研究在侧栏、README 栏目表、首页目录里是研究工具的一项;/quant 与 /quant/:tab 同款分页约定:
      // 两个分页(拥挤与趋同 / 资金与杠杆动向)是页面里的分页,不占侧栏,tab 不认识的回落 crowding。
      { path: "/quant", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Quant")).Quant })), },
      { path: "/quant/:tab", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Quant")).Quant })), },
      // 四度空间(TPO)在侧栏、README 栏目表、首页目录里是研究工具的一项;范围 / 指数 / 代码 / 档位 / 日子走查询参数,不进路由。
      { path: "/tpo", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Tpo")).Tpo })), },
      { path: "/my-stocks", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/MyStocks")).MyStocks })), },
      { path: "/calendar", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Calendar")).Calendar })), },
      { path: "/backtest", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Backtest")).Backtest })), },
      { path: "/research", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Research")).Research })), },
      { path: "/debate", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Debate")).DebatePage })), },
      { path: "/my-reports", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/MyReports")).MyReports })), },
      { path: "/notes", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Notes")).Notes })), },
      { path: "/shared", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/SharedSpace")).SharedSpace })), },
      { path: "/users", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Users")).UsersPage })), },
      { path: "/inbox", lazy: () => lazyRoute(async () => ({ Component: (await import("@/pages/Inbox")).Inbox })), },
      { path: "/settings", element: <Settings /> },
      // 旧地址保留兼容（收藏的书签、旧提醒里的链接）：自选和持仓并成「自选与持仓」。
      // 多空辩论 10-09 又回到单独一页（/debate）；个股页旧的 ?tab=debate 由个股页自己跳过去。
      { path: "/stock-data", element: <Moved to="/research" /> },
      { path: "/watchlist", element: <Moved to="/my-stocks" tab="watch" /> },
      { path: "/portfolio", element: <Moved to="/my-stocks" tab="hold" /> },
    ],
  },
]);

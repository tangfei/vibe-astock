import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeftRight, CalendarDays, Gavel, RefreshCw, RotateCcw, Zap } from "lucide-react";
import { StockPeekDrawer } from "@/components/StockPeekDrawer";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageTabs, type PageTab } from "@/components/ui/PageTabs";
import { cn } from "@/lib/utils";
import { FlowTab } from "@/shortline/FlowTab";
import { IntradayTab } from "@/shortline/IntradayTab";
import { LiveTab } from "@/shortline/LiveTab";

type Tab = "live" | "intraday" | "flow";
const TABS: PageTab<Tab>[] = [
  { key: "live", label: "实时动态", icon: Zap },
  { key: "intraday", label: "竞价与盘中路径", icon: Gavel },
  { key: "flow", label: "资金流向", icon: ArrowLeftRight },
];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 分页由地址推导(不另存一份状态):/watch/flow → 资金流向、/watch/intraday → 竞价与盘中,其余 → 实时动态。
 * 资金流向走 /watch/:tab(页面里的分页,不占侧栏);竞价与盘中是侧栏里的一项,地址写死。
 * 市场云图 2026-12-12 起是侧栏单独一项(/watch/map 静态路由),不再占这条分页条。 */
function tabOf(pathname: string): Tab {
  const p = pathname.replace(/\/+$/, "");
  if (p === "/watch/flow") return "flow";
  if (p === "/watch/intraday") return "intraday";
  return "live";
}

const SUBTITLE: Record<Tab, string> = {
  live: "持仓与自选、昨日梯队、大票的当下读数和盘中异动 · 页面开着就自动刷新,实际时效以行情时间为准",
  intraday: "昨日涨停股的竞价强弱、全天几个时点的情绪路径、昨晚验证条件的盘中读数",
  flow: "板块、个股、指数贡献三条资金流读数:主力净额流入 / 流出榜、指数涨跌拆到成分头上 · 时效与缺口写在每一段段头",
};

/**
 * 盯盘(Vibe AStock 短线,Simon 2026-10-10 定在首页和复盘之间):盘中看昨日涨停股怎么走、持仓自选有没有异动,
 * 外加资金流向一条市场级读数;市场云图 2026-12-12 起单独一页(侧栏 /watch/map)。
 * - 实时动态:页面开着就盯,自动刷新;切走页面就停。
 * - 竞价与盘中路径:后台按时点自动存快照;`?date=` 回看以前存的(**只有这一页吃 date**)。
 * - 资金流向:板块 / 个股 / 指数贡献三个子视图,都是当下口径(不发 date);静默重读只在页面前台打。
 *   个股榜的名称是跨榜单速览抽屉的入口(公开行情与披露);抽屉开着时这一段让出 AI 上下文,由抽屉登记。
 * - 市场云图(单独一页):行业 × 个股的矩形树图,15 秒静默重读;画布之外永远留一份行业聚合文字榜。
 * 四个分页互斥挂载:同一时刻只有一页登记 AI 上下文,天然不抢(速览抽屉是盖在页上的抽屉,开着时接管这一份)。
 */
export function Watch() {
  const { pathname, key: locationKey } = useLocation();
  const tab = tabOf(pathname);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const picked = params.get("date");
  const date = picked && ISO_DAY.test(picked) ? picked : null;
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  // 跨榜单个股速览抽屉:榜单(资金流向 · 个股)里点名称打开,只看公开行情与披露;null = 关着
  const [peekSelection, setPeekSelection] = useState<{ symbol: string; locationKey: string } | null>(null);
  // 选择只属于打开它的那一次路由;浏览器前进/后退也不能把旧抽屉带到别的分页。
  const peek = peekSelection?.locationKey === locationKey && tab === "flow" ? peekSelection.symbol : null;
  const setPeek = useCallback((symbol: string | null) => setPeekSelection(symbol ? { symbol, locationKey } : null), [locationKey]);
  const closePeek = useCallback(() => setPeekSelection(null), []);
  useEffect(() => { setPeekSelection(null); }, [locationKey]);

  const setDate = (d: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (d) next.set("date", d); else next.delete("date");
    return next;
  });
  // date 只喂竞价与盘中:切到资金流向时不带它(那页是当下口径)
  // 切分页收起速览抽屉:抽屉属于当前页的榜单交互;切走后目标分页自己登记 AI 上下文,归属不打架
  const pickTab = (t: Tab) => { setPeek(null); navigate({ pathname: t === "live" ? "/watch" : `/watch/${t}`, search: t === "intraday" && params.toString() ? `?${params}` : "" }); };

  return (
    <div>
      <PageHeader title="盯盘" subtitle={SUBTITLE[tab]} actions={tab === "intraday" ? (
        <>
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground">
            <CalendarDays className="h-3.5 w-3.5" />
            <span className="sr-only">看哪一天</span>
            <input type="date" aria-label="看哪一天" value={date ?? ""} onChange={(ev) => setDate(ev.target.value || null)}
              className="bg-transparent text-foreground outline-none" />
          </label>
          {date && (
            <button type="button" onClick={() => setDate(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">
              <RotateCcw className="h-3.5 w-3.5" /> 回到今天
            </button>
          )}
          <button type="button" onClick={() => setRefreshNonce((n) => n + 1)} disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
            <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} /> 刷新
          </button>
        </>
      ) : null} />
      <PageTabs label="盯盘的分页" value={tab} onChange={pickTab} options={TABS} />
      {tab === "live" ? <LiveTab />
        : tab === "intraday" ? <IntradayTab key={date ?? "today"} date={date} refreshNonce={refreshNonce} onBusy={setBusy} />
        : <FlowTab onPickStock={setPeek} contextPaused={peek !== null} />}
      {/* 抽屉挂在页这一级:切分页不丢;开着时资金流向那一段让出 AI 上下文 */}
      <StockPeekDrawer symbol={peek} onClose={closePeek} />
    </div>
  );
}

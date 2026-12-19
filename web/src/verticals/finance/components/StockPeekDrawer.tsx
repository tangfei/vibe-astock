/**
 * 跨榜单个股速览抽屉(TSP 工作包 4):盯盘 · 资金流向 · 个股这类榜单里点一只票的名字,
 * 右侧开抽屉,只看公开行情(K 线,展开才取)与东财 F10 公开披露(公司档案);Esc / 关闭按钮回原页,列表原地不动。
 * 🔴 纪律:不读持仓 / 成交 / 成本台账 —— 抽屉只挂上面两张公开卡,台账种类一个都不碰;
 * 给 AI 的上下文由 peekContext 只拼公开事实,且按规范化代码对齐(A 的晚回不混进 B);
 * 认不出的代码当场说认不出 —— 两张卡都不挂载,一个请求都不发;symbol=null 什么都不渲染。
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CandlestickChart, X } from "lucide-react";
import { indicatorContextText, type IndicatorReadings } from "@/lib/indicators";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { dossierSummary, type StockDossierResult } from "@/lib/stockDossier";
import { useAiPage } from "../../../core/ai/pageContext";
import { CompanyDossierCard } from "./CompanyDossierCard";
import { KlineCard } from "./KlineCard";

const BTN = "inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground";

const PEEK_SUGGESTIONS = [
  "这只票的概念板块归属与主营构成,说明了什么已披露的结构",
  "均线 / MACD / KDJ / RSI 的读数怎么读,口径是什么",
  "股东名册与股本结构里,有哪些已披露的事实",
];

/**
 * 给 AI 的上下文:只拼公开事实 —— 公司档案摘要 + 最新走势读数,两份都按规范化代码对齐
 * (对不上代码的,比如换了股票后上一只晚回来的,不进这一只的上下文)。
 * 🔴 不含个人成本 / 数量 / 盈亏(台账数据不进 AI 的纪律),没到的照实写「还没到」,不冒充有。
 */
export function peekContext(
  symbol: string | null,
  dossier: StockDossierResult | null,
  readings: IndicatorReadings | null,
): string | null {
  const shown = symbol === null ? null : normalizeMarketSymbol(symbol);
  if (!shown) return null;
  const parts = [`个股速览 ${shown}(只含公开行情与披露,不含个人台账):`];
  const d = dossier && dossier.symbol === shown ? dossier : null;
  const rd = readings && readings.symbol === shown ? readings : null;
  if (d) parts.push(dossierSummary(d).join("\n"));
  if (rd) parts.push(indicatorContextText(rd));
  if (!d && !rd) parts.push("档案与走势读数还没到或没取到。");
  return parts.join("\n");
}

/**
 * 抽屉容器:代码规范化、Esc / 焦点归还、公开卡挂载(档案即取,走势展开才取)。
 * 档案与读数都按「是哪只的」记下来,推导时再对一遍代码 —— A 切到 B 后 A 晚回不展示。
 * 抽屉开着就接管本页 AI 上下文(useAiPage);关着(symbol=null)不登记也不清,交给底下那一页。
 */
export function StockPeekDrawer({ symbol, onClose }: { symbol: string | null; onClose: () => void }) {
  const shown = symbol === null ? null : normalizeMarketSymbol(symbol);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  /** 走势图展开在**哪只**上:记代码不记布尔 —— 换了代码自然收回折叠,不用 effect 去清 */
  const [chartFor, setChartFor] = useState<string | null>(null);
  const [dossier, setDossier] = useState<{ symbol: string; r: StockDossierResult } | null>(null);
  const [readings, setReadings] = useState<{ symbol: string; r: IndicatorReadings } | null>(null);

  const d = shown && dossier?.symbol === shown ? dossier.r : null;
  const rd = shown && readings?.symbol === shown ? readings.r : null;
  // 卡的回调要稳定引用(CompanyDossierCard 的取数 effect 依赖 onData):换代码时重建,别每帧换
  const onDossier = useCallback((r: StockDossierResult | null) => setDossier(shown && r ? { symbol: shown, r } : null), [shown]);
  const onReadings = useCallback((r: IndicatorReadings | null) => setReadings(shown && r ? { symbol: shown, r } : null), [shown]);

  const ctx = shown ? peekContext(symbol, d, rd) : null;
  useAiPage(ctx && shown ? { key: `watch:peek:${shown}`, title: `个股速览 · ${shown}`, context: ctx, suggestions: PEEK_SUGGESTIONS } : null, symbol !== null);

  // 键盘与焦点:打开时焦点落关闭按钮,Esc 关,关掉把焦点还给打开它的元素(和 ConfirmDialog 同一套约定)
  useEffect(() => {
    if (symbol === null) return;
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus?.(); };
  }, [symbol, onClose]);

  if (symbol === null) return null;

  return (
    // 层级:盖住页面内容,但留在 AI 入口(AiDock 触发钮 z-40 / 面板 z-50)与侧栏(z-50)之下 ——
    // 抽屉开着也能点「问 AI」问这只票(上下文就是上面登记的那份);确认弹窗 z-[80] 仍在最上。
    // 面板 pt-12 给悬浮的 AI 入口钮让出右上角,不跟关闭按钮打架。
    <div className="fixed inset-0 z-[35]">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="false" aria-labelledby={titleId}
        className="absolute right-0 top-0 flex h-full w-full max-w-xl flex-col gap-3 overflow-y-auto border-l border-border/60 bg-background p-5 pt-12 shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id={titleId} className="text-base font-semibold tracking-tight">
              个股速览{shown && <> <span className="font-mono text-sm font-normal text-muted-foreground">{shown}</span></>}
            </h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">只含公开行情与披露结构;不读你的持仓、成交与成本台账。</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="关闭个股速览" title="关闭(Esc)" className={BTN}>
            <X className="h-4 w-4" />
          </button>
        </div>

        {!shown ? (
          <p className="text-sm leading-6 text-muted-foreground">
            认不出这个代码「{symbol}」:支持 A 股、港股、美股的常见写法,如 600519、600519.SH、00700.HK、AAPL。
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setChartFor(chartFor === shown ? null : shown)} aria-expanded={chartFor === shown} className={BTN}>
                <CandlestickChart className="h-3.5 w-3.5" /> {chartFor === shown ? "收起走势图" : "展开走势图"}
              </button>
              <span className="text-[11px] text-muted-foreground">展开才取行情</span>
            </div>
            {chartFor === shown && <KlineCard symbol={shown} onReadings={onReadings} />}
            <CompanyDossierCard symbol={shown} onData={onDossier} />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * 四度空间(TPO / Market Profile):指数 / 个股分钟 / 日 / 周 / 月 K 线的时间价格分布 —— POC、价值区域、
 * IB 与 HVN / LVN / 缺口读数;方向读数只给条件命中率(历史同结构日子的次日上涨率 + 样本数)。
 * 研究工具组(/tpo,侧栏「研究工具」量化研究之后的一项)。两个范围:大盘(缺省,四个 A 股指数)与个股(代码输入 + 自选快选)。
 * 范围、指数、代码、档位、日子都进 URL 查询参数(可收藏、可分享);刷新按钮 = 当前查询带 refresh=1 重取一次。
 * 🔴 分布是事后事实,不是信号;方向读数是条件命中率,是历史频率读数、不是预测,同样不构成买卖建议;
 * 这页没有金额、持仓与个人数据 —— AI 上下文只放分布读数与方向读数,个股范围再多一段公开披露的公告标题。
 */
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Activity, CandlestickChart, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageTabs, type PageTab } from "@/components/ui/PageTabs";
import { cn } from "@/lib/utils";
import { CN_INDEX_CODES, CN_INDEX_SPECS } from "@/lib/api";
import { loadWatch, watchNameOf } from "@/lib/watchlist";
import { cnTpoSymbol } from "@/tpo/marketCode";
import { StockNotesView, stockNotesSummary, useStockNotes } from "@/tpo/StockNotes";
import { isMultiPeriod, TPO_STOCK_SUGGESTIONS, TpoPanel } from "@/tpo/TpoPanel";

type Scope = "market" | "stock";
const SCOPES: PageTab<Scope>[] = [
  { key: "market", label: "大盘", icon: Activity },
  { key: "stock", label: "个股", icon: CandlestickChart },
];
/** 档位(与取数层 sources/tpo.py 的 PERIODS 同一套):分钟档 + 日 / 周 / 月档;缺省 m5 不写进地址 */
const PERIODS = [
  { key: "m1", label: "1 分" }, { key: "m5", label: "5 分" }, { key: "m15", label: "15 分" },
  { key: "m30", label: "30 分" }, { key: "m60", label: "60 分" },
  { key: "day", label: "日" }, { key: "week", label: "周" }, { key: "month", label: "月" },
] as const;
const DEFAULT_PERIOD = "m5";
const DEFAULT_INDEX = "sh000001";
/** 自选快选最多列几只 */
const WATCH_QUICK = 10;

export function Tpo() {
  const [params, setParams] = useSearchParams();
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const scope: Scope = params.get("scope") === "stock" ? "stock" : "market";
  const indexParam = params.get("index") ?? "";
  const indexCode = CN_INDEX_CODES.includes(indexParam) ? indexParam : DEFAULT_INDEX;
  const stockRaw = params.get("symbol") ?? "";
  const stockSymbol = cnTpoSymbol(stockRaw);
  const periodParam = params.get("period") ?? "";
  const period = PERIODS.some((p) => p.key === periodParam) ? periodParam : DEFAULT_PERIOD;
  const day = params.get("day") ?? "";
  // 个股代码的输入草稿:提交(回车 / 「取」)才写进地址,不然每敲一个字就是一次导航
  const [draft, setDraft] = useState(stockRaw);
  const watch = loadWatch(); // 同步读缓存(main.tsx 在挂载前灌好);空 = 还没有自选
  // 个股范围的公告(综合信息):大盘范围不取;换代码、段头刷新都重取。没取到照实说,不拿空列表冒充「没有公告」
  const notes = useStockNotes(scope === "stock" ? stockSymbol : null, refreshNonce);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null || value === "") next.delete(key); else next.set(key, value);
    setParams(next);
  };

  return (
    <div>
      <PageHeader title="四度空间" subtitle="分钟 / 日 / 周 / 月 K 线的时间价格分布(TPO / Market Profile):POC、价值区域、IB 与字母密度 —— 分布是事后事实,不是信号;方向读数是条件命中率(算式与样本数见 calc/SPEC.md §2e),是历史频率读数、不构成买卖建议;个股范围再结合近期公告一起读" actions={(
        <button type="button" onClick={() => setRefreshNonce((n) => n + 1)} disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
          <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} /> 刷新
        </button>
      )} />
      <PageTabs label="四度空间范围" value={scope} options={SCOPES}
        onChange={(s) => setParam("scope", s === "market" ? null : "stock")} />

      {scope === "market" ? (
        <div role="group" aria-label="指数选择" className="mb-3 flex flex-wrap gap-1.5">
          {CN_INDEX_SPECS.map(([code, name]) => (
            <button key={code} type="button" aria-pressed={code === indexCode} onClick={() => setParam("index", code === DEFAULT_INDEX ? null : code)}
              className={cn("rounded-lg border px-2.5 py-1 text-xs", code === indexCode ? "border-primary/50 bg-primary/10 font-medium text-primary" : "border-border/60 text-muted-foreground hover:text-foreground")}>
              {name}
            </button>
          ))}
        </div>
      ) : (
        <div className="mb-3 space-y-2">
          <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); setParam("symbol", draft.trim() || null); }}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="个股代码" placeholder="沪深 6 位代码(如 600519 / sz300308)"
              className="rounded-lg border border-border/60 bg-transparent px-2.5 py-1 text-xs outline-none focus:border-primary/50" />
            <button type="submit" className="rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">取</button>
          </form>
          {watch.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">自选:</span>
              {watch.slice(0, WATCH_QUICK).map((code) => {
                const full = cnTpoSymbol(code);
                return (
                  <button key={code} type="button" disabled={!full} title={full ? undefined : "北交所 / 非沪深:腾讯 K 线不支持"}
                    onClick={() => { setDraft(code); setParam("symbol", code); }}
                    className={cn("rounded-lg border px-2 py-0.5", full === stockSymbol ? "border-primary/50 bg-primary/10 font-medium text-primary" : "border-border/60 text-muted-foreground hover:text-foreground", !full && "opacity-50")}>
                    {watchNameOf(code) ?? code}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <div role="group" aria-label="档位" className="inline-flex items-center gap-1 rounded-lg border border-border/60 p-0.5">
          {PERIODS.map((p) => (
            <button key={p.key} type="button" aria-pressed={p.key === period} onClick={() => setParam("period", p.key === DEFAULT_PERIOD ? null : p.key)}
              className={cn("rounded-md px-2 py-0.5 tabular-nums", p.key === period ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:text-foreground")}>
              {p.label}
            </button>
          ))}
        </div>
        <label className="inline-flex items-center gap-1 text-muted-foreground">
          日子 <input type="date" value={day} onChange={(e) => setParam("day", e.target.value || null)} aria-label="交易日"
            className="rounded-lg border border-border/60 bg-transparent px-2 py-0.5 text-xs outline-none focus:border-primary/50" />
        </label>
        <span className="text-[11px] text-muted-foreground/70">
          {isMultiPeriod(period)
            ? "留空 = 最新一根;日 / 周 / 月 K 线最多回看 640 根(默认前复权);周 / 月档的日子按周期覆盖范围认"
            : "留空 = 最新有分钟数据的一天;腾讯分钟线只回看最近 320 根"}
        </span>
      </div>

      {scope === "market" ? (
        <TpoPanel symbol={indexCode} day={day || undefined} period={period === DEFAULT_PERIOD ? undefined : period} refreshNonce={refreshNonce} onBusy={setBusy} />
      ) : stockSymbol ? (
        <div className="space-y-3">
          <TpoPanel symbol={stockSymbol} day={day || undefined} period={period === DEFAULT_PERIOD ? undefined : period}
            refreshNonce={refreshNonce} onBusy={setBusy}
            contextExtra={stockNotesSummary(notes)} suggestions={TPO_STOCK_SUGGESTIONS} />
          <StockNotesView notes={notes} />
        </div>
      ) : (
        <div className="glass p-6">
          <p role="status" className="text-sm text-muted-foreground">
            {stockRaw
              ? `认不出「${stockRaw}」是沪深代码:写 6 位代码(可带 sh / sz 前缀,如 600519 / sz300308),或从自选里点一只。北交所不支持(腾讯 K 线为空)。`
              : "写一只沪深 6 位代码(如 600519 / sz300308),或从上面自选里点一只。北交所不支持(腾讯 K 线为空)。"}
          </p>
        </div>
      )}
    </div>
  );
}
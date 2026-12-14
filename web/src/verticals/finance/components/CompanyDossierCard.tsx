import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, RefreshCw } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { backend, ApiError } from "@/lib/backend";
import { amountText } from "@/lib/earningsBrief";
import { pctText, ratioText, sharesText, type BusinessRow, type HolderTable, type StockDossierResult } from "@/lib/stockDossier";
import { shortTime } from "@/lib/chatSources";
import { cn } from "@/lib/utils";

const BTN = "inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50";
const BOX = "rounded-lg border border-border/50 px-3 py-2.5";
const TH = "whitespace-nowrap px-2 py-1.5 text-left font-normal";
const TD = "px-2 py-1.5 align-top";

/**
 * 个股深挖 · 公司档案:A 股的概念 / 板块归属、主营构成与各业务占比、十大股东与十大流通股东、股本结构。
 * 东财 F10 公开披露;占比、持股数是源给原值,不换算。数字照抄,不用红绿(这里不是行情涨跌的颜色位)。
 * `onData` 把结果交给页面拼「问 Agent」的上下文。
 */
export function CompanyDossierCard({ symbol, onData }: { symbol: string; onData: (r: StockDossierResult | null) => void }) {
  const [data, setData] = useState<StockDossierResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async (refresh: boolean) => {
    const my = ++seq.current;
    setLoading(true);
    setError("");
    if (!refresh) { setData(null); onData(null); }
    try {
      const r = await backend.stockDossier({ symbol, refresh });
      if (my !== seq.current) return;
      setData(r);
      onData(r);
    } catch (e) {
      if (my === seq.current) setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [symbol, onData]);

  useEffect(() => {
    void load(false);
    return () => { seq.current++; };
  }, [load]);

  return <GlassCard className="mb-4">
    <DossierView data={data} loading={loading} error={error} onRefresh={() => void load(true)} />
  </GlassCard>;
}

/** 主营构成按口径分组(后端已排好序,这里只分组不改序) */
function groupBySplit(rows: BusinessRow[]): [string, BusinessRow[]][] {
  const by = new Map<string, BusinessRow[]>();
  for (const r of rows) {
    const g = by.get(r.split) ?? [];
    g.push(r);
    by.set(r.split, g);
  }
  return [...by.entries()];
}

function BusinessTable({ rows }: { rows: BusinessRow[] }) {
  return <div className="-mx-2 overflow-x-auto">
    <table className="w-full min-w-[480px] border-collapse text-sm">
      <thead>
        <tr className="border-b border-border/60 text-xs text-muted-foreground">
          {["分项", "收入占比", "收入", "毛利率"].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((b) => <tr key={`${b.split}|${b.item}`} className="border-b border-border/30 last:border-0">
          <td className={cn(TD, "font-medium")}>{b.item}</td>
          <td className={cn(TD, "font-mono tabular-nums")}>
            {ratioText(b.share)}
            {b.share !== null && <span className="mt-1 block h-1 w-24 rounded-full bg-primary/15" aria-hidden="true">
              <span className="block h-1 rounded-full bg-primary/60" style={{ width: `${Math.min(100, Math.max(0, b.share! * 100))}%` }} />
            </span>}
          </td>
          <td className={cn(TD, "font-mono text-xs tabular-nums text-muted-foreground")}>{amountText(b.revenue, "元")}</td>
          <td className={cn(TD, "font-mono text-xs tabular-nums text-muted-foreground")}>{ratioText(b.gross_margin)}</td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function HolderBlock({ label, note, table }: { label: string; note: string; table: HolderTable }) {
  return <div>
    <h4 className="mb-0.5 text-xs font-semibold">{label}</h4>
    <p className="mb-1.5 text-[11px] text-muted-foreground">{table.period ? `报告期 ${table.period}` : "报告期没取到"} · {note}</p>
    {table.rows.length ? <div className="-mx-2 overflow-x-auto">
      <table className="w-full min-w-[360px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border/60 text-xs text-muted-foreground">
            {["#", "股东", "持股数", "占比", "较上期"].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((h) => <tr key={`${table.period}|${h.rank}`} className="border-b border-border/30 last:border-0">
            <td className={cn(TD, "font-mono text-xs tabular-nums text-muted-foreground")}>{h.rank}</td>
            <td className={cn(TD, "max-w-[180px] font-medium leading-5")} title={h.holder_type ? `股东性质:${h.holder_type}` : undefined}>{h.name}</td>
            <td className={cn(TD, "whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground")}>{sharesText(h.shares)}</td>
            <td className={cn(TD, "whitespace-nowrap font-mono text-xs tabular-nums")}>{h.ratio === null ? "—" : `${h.ratio.toFixed(2)}%`}</td>
            <td className={cn(TD, "whitespace-nowrap text-xs text-muted-foreground")}>{h.change ?? "—"}</td>
          </tr>)}
        </tbody>
      </table>
    </div> : <p className="text-xs text-muted-foreground">没取到或为空</p>}
  </div>;
}

/** 拿到数据以后的整卡(纯展示):容器负责取数,测试和「重新取」都走这里 */
export function DossierView({ data, loading, error, onRefresh }: { data: StockDossierResult | null; loading: boolean; error: string; onRefresh: () => void }) {
  return <>
    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Building2 className="h-4 w-4 text-primary" /> 公司档案</h3>
      <button type="button" onClick={onRefresh} disabled={loading} className={BTN} title="不用缓存,全部重新取">
        <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> 重新取
      </button>
    </div>
    <p className="mb-3 text-xs leading-5 text-muted-foreground">
      概念 / 板块归属、主营构成与各业务占比、十大股东与十大流通股东、股本结构。东财 F10 公开披露,占比和持股数是源给原值;只描述已披露的结构,不构成投资建议。
    </p>

    {error && <p role="alert" className="mb-3 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">{error}</p>}
    {loading && !data && <p role="status" className="py-3 text-sm text-muted-foreground">正在取公司档案…</p>}

    {data && <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className={BOX}>
          <p className="text-[11px] text-muted-foreground">行业 · 上市</p>
          <p className="mt-0.5 text-sm font-medium leading-5">{data.industry ?? "行业没取到"}</p>
          <p className="text-xs text-muted-foreground">{data.list_date ? `上市 ${data.list_date}` : "上市日没取到"}</p>
        </div>
        <div className={BOX}>
          <p className="text-[11px] text-muted-foreground">总股本</p>
          <p className="mt-0.5 font-mono text-base font-bold tabular-nums">{sharesText(data.total_shares)}</p>
        </div>
        <div className={BOX}>
          <p className="text-[11px] text-muted-foreground">流通股本</p>
          <p className="mt-0.5 font-mono text-base font-bold tabular-nums">{sharesText(data.float_shares)}</p>
        </div>
        <div className={BOX}>
          <p className="text-[11px] text-muted-foreground">总市值 · 流通市值</p>
          <p className="mt-0.5 font-mono text-base font-bold tabular-nums">{amountText(data.market_cap, "元")}</p>
          <p className="text-xs text-muted-foreground">流通 {amountText(data.float_market_cap, "元")}</p>
        </div>
      </div>

      <div className="mb-4">
        <h4 className="mb-1.5 text-xs font-semibold">概念 · 板块{data.concepts.length ? `(${data.concepts.length})` : ""}</h4>
        {data.concepts.length ? <div className="flex flex-wrap gap-1.5">
          {data.concepts.map((c) => <span key={`${c.code ?? ""}|${c.name}`}
            title={[c.code ? `板块代码 ${c.code}` : "", c.lead ? `龙头 ${c.lead}` : "", c.change_pct !== null ? `当日 ${pctText(c.change_pct)}` : ""].filter(Boolean).join(" · ") || undefined}
            className="rounded-md border border-border/60 px-2 py-0.5 text-xs">{c.name}</span>)}
        </div> : <p className="text-xs text-muted-foreground">没取到或为空</p>}
      </div>

      <div className="mb-4">
        <h4 className="mb-1.5 text-xs font-semibold">主营构成{data.business.length ? ` · ${data.business[0]!.period}` : ""}</h4>
        {data.business.length ? groupBySplit(data.business).map(([split, rows]) => <div key={split} className="mb-3 last:mb-0">
          <p className="mb-1 text-[11px] text-muted-foreground">{split}</p>
          <BusinessTable rows={rows} />
        </div>) : <p className="text-xs text-muted-foreground">没取到或为空</p>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <HolderBlock label="十大股东" note="占总股本" table={data.holders} />
        <HolderBlock label="十大流通股东" note="占流通股本" table={data.free_holders} />
      </div>

      {data.gaps.length > 0 && <div className="mt-4">
        <h4 className="mb-1 text-xs font-semibold">没取到的</h4>
        <ul className="space-y-1 text-xs text-muted-foreground">{data.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
      </div>}
      <p className="mt-3 text-[11px] leading-4 text-muted-foreground/80">
        来源:{data.sources.join("、")}{data.fetched_at && <> · 取于 {shortTime(data.fetched_at)}(北京时间){data.cached ? ",用的是缓存" : ""}</>}。
        股本与股东名册以最新报告期为源,公司公告为准。
      </p>
    </>}
  </>;
}
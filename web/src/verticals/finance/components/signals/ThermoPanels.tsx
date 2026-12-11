/**
 * 产业信号的三个温度计面板：台系月营收 / 大宗原材料 / DRAM 现货。
 * 每个面板 = useThermo（直连 backend.fetch + lib/signals 解析）+ 展示型 View（props 驱动，SSR 测试可喂夹具）。
 *
 * 🔴 口径（与全页一致）：
 *   - 取不到的读数写明原因、显示「—」，不显示成 0（取数层 num() 已把缺失给 null）；
 *   - 护栏（extra.guard）原文进「怎么读这组数」，不改写；
 *   - partial 照实用并写明 partial 原因；失败品类逐项给原因卡，不假装有数。
 */
import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Info, RefreshCw } from "lucide-react";
import { backend, type Envelope } from "@/lib/backend";
import { shortTime } from "@/lib/chatSources";
import { tone } from "@/lib/journal";
import {
  commodityFromEnvelope, dramFromEnvelope, fmtNum, fmtPct, guardItems, itemErrors,
  twRevenueFromEnvelope, type SpotData, type SpotItem, type TwRevenueData,
} from "@/lib/signals";
import { BTN_GHOST } from "@/components/ui/btnStyles";
import { cn } from "@/lib/utils";

/** 直连取数 + 解析：进页面先吃缓存（refresh=false），刷新按钮再强制重取。 */
function useThermo<T>(endpoint: string, parse: (env: Envelope) => T) {
  const [data, setData] = useState<T | null>(null);
  const [gap, setGap] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    try {
      const r = await backend.fetch(endpoint, { refresh });
      setData(parse(r.envelope));
      setGap(null);
    } catch (e) {
      setData(null);
      setGap(e instanceof Error ? e.message : String(e));
    }
    setLoading(false);
  }, [endpoint, parse]);
  useEffect(() => { void load(false); }, [load]);
  return { data, gap, loading, refresh: () => void load(true) };
}

/* ────────────────────────── 共用件 ────────────────────────── */

interface ViewProps<T> {
  data: T | null;
  gap: string | null;
  loading: boolean;
  /** 容器面板才传；测试直接喂数据时不传，刷新按钮不渲染 */
  onRefresh?: () => void;
}

function ThermoHeader({ intro, data, loading, onRefresh }: { intro: string; data: { fetchedAt?: string } | null; loading: boolean; onRefresh?: () => void }) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <p className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
        {intro}
        {data?.fetchedAt && ` 取于 ${shortTime(data.fetchedAt)}（北京时间）。`}
        {loading && " 正在取…"}
      </p>
      {onRefresh && (
        <button type="button" onClick={onRefresh} disabled={loading} className={cn(BTN_GHOST, "shrink-0")}>
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          {loading ? "取数中…" : "刷新"}
        </button>
      )}
    </div>
  );
}

/** 请求层就没取到（信封都没回来）的原因 */
function GapAlert({ gap }: { gap: string | null }) {
  if (!gap) return null;
  return (
    <p role="alert" className="mb-3 flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> 没取到：{gap}
    </p>
  );
}

/** partial 原因 + 归不了项的失败说明 */
function MetaNotes({ degraded, notes }: { degraded: string | null; notes: string[] }) {
  if (!degraded && notes.length === 0) return null;
  return (
    <div className="mb-3 space-y-1">
      {degraded && <p className="rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-1.5 text-xs text-warning">{degraded}</p>}
      {notes.map((n, i) => (
        <p key={i} className="rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-1.5 text-xs text-warning">· {n}</p>
      ))}
    </div>
  );
}

/** 怎么读这组数：护栏原文按分号拆条，不改词 */
function GuardBox({ guard }: { guard: string }) {
  const items = guardItems(guard);
  if (items.length === 0) return null;
  return (
    <div className="mt-4 rounded-xl border border-border/60 bg-muted/20 p-4">
      <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
        <Info className="h-4 w-4 text-primary" /> 怎么读这组数
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-xs leading-relaxed text-muted-foreground">
        {items.map((g, i) => <li key={i}>{g}</li>)}
      </ol>
    </div>
  );
}

function NoRows({ hasReason }: { hasReason: boolean }) {
  return (
    <p className="py-6 text-center text-sm text-muted-foreground/70">
      {hasReason ? "这一轮没有取到条目，原因见上。" : "这一轮没有取到条目。"}
    </p>
  );
}

/* ────────────────────────── 台系月营收 ────────────────────────── */

export function TwRevenueView({ data, gap, loading, onRefresh }: ViewProps<TwRevenueData>) {
  const intro = "台光 / 台燿 / 金像电 / 联亚的月营收（月环比 / 同比 / 累计同比）+ 台光对金像电的差分归因。FinMind 公开接口，资料月通常落后约 1 个月。";
  if (gap) return <div><ThermoHeader intro={intro} data={data} loading={loading} onRefresh={onRefresh} /><GapAlert gap={gap} /></div>;
  if (!data) return <div><ThermoHeader intro={intro} data={null} loading={loading} onRefresh={onRefresh} /><p role="status" className="py-6 text-center text-sm text-muted-foreground/70">{loading ? "正在取…" : "还没有数据，点上方「刷新」拉取。"}</p></div>;

  const failed = data.status === "failed" && data.companies.length === 0;
  return (
    <div>
      <ThermoHeader intro={intro} data={data} loading={loading} onRefresh={onRefresh} />
      {failed && (
        <p role="alert" className="mb-3 flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> 没取到：{data.reason || data.degraded || "取数层没有给出原因"}
        </p>
      )}
      <MetaNotes degraded={failed ? null : data.degraded} notes={data.errors} />
      {data.companies.length > 0 ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b border-border/60 text-left text-[11px] text-muted-foreground">
                  <th className="py-1.5 pr-2 font-medium">公司</th>
                  <th className="py-1.5 pr-2 font-medium">资料月</th>
                  <th className="py-1.5 pr-2 text-right font-medium">营收</th>
                  <th className="py-1.5 pr-2 text-right font-medium">环比</th>
                  <th className="py-1.5 pr-2 text-right font-medium">同比</th>
                  <th className="py-1.5 pr-2 text-right font-medium">累计同比</th>
                  <th className="py-1.5 font-medium">近 4 月环比</th>
                </tr>
              </thead>
              <tbody>
                {data.companies.map((c) => (
                  <tr key={c.ticker} className="border-b border-border/40 align-top">
                    <td className="py-1.5 pr-2">
                      <span className="font-mono text-muted-foreground">{c.ticker}</span>{" "}
                      <span className="font-medium">{c.name}</span>
                      {c.stale && <span className="ml-1 rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning">资料月陈旧</span>}
                    </td>
                    <td className="py-1.5 pr-2 font-mono whitespace-nowrap">
                      {c.period || "—"}
                      {c.lagMonths != null && <span className="text-muted-foreground">（落后 {c.lagMonths} 月）</span>}
                    </td>
                    <td className="py-1.5 pr-2 text-right font-mono whitespace-nowrap">
                      {fmtNum(c.revenue)} <span className="text-muted-foreground">{c.unit}</span>
                    </td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono", tone(c.momPct))}>{fmtPct(c.momPct)}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono", tone(c.yoyPct))}>{fmtPct(c.yoyPct)}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono", tone(c.cumYoyPct))}>{fmtPct(c.cumYoyPct)}</td>
                    <td className="py-1.5 font-mono text-[11px] whitespace-nowrap">
                      {c.momSeq.length > 0
                        ? c.momSeq.map((v, i) => (
                            <span key={i} className={cn(i === c.momSeq.length - 1 && "font-semibold", tone(v))}>
                              {v.toFixed(1)}{i < c.momSeq.length - 1 && <span className="text-muted-foreground/50"> → </span>}
                            </span>
                          ))
                        : <span className="text-muted-foreground">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.differential && (
            <div className="mt-3 rounded-xl border border-primary/25 bg-primary/5 p-3.5 text-sm leading-relaxed">
              <b>台光 vs 金像电（差分）</b>：台光环比{" "}
              <span className={cn("font-mono font-semibold", tone(data.differential.cclMomPct))}>{fmtPct(data.differential.cclMomPct)}</span>、金像电环比{" "}
              <span className={cn("font-mono font-semibold", tone(data.differential.pcbMomPct))}>{fmtPct(data.differential.pcbMomPct)}</span>
              {data.differential.reading && <> —— {data.differential.reading}</>}
            </div>
          )}
          {data.missingMetrics.length > 0 && (
            <p className="mt-2 text-[11px] text-muted-foreground/70">本轮缺的读数（缺就是缺，不补 0）：{data.missingMetrics.join("；")}</p>
          )}
        </>
      ) : !failed ? (
        <NoRows hasReason={!!data.degraded || data.errors.length > 0 || data.missingMetrics.length > 0} />
      ) : null}
      <GuardBox guard={data.guard} />
    </div>
  );
}

/* ────────────────────────── 大宗原材料 / DRAM 现货（同一种卡片） ────────────────────────── */

function SpotCardView({ it, kind }: { it: SpotItem; kind: "commodity" | "dram" }) {
  return (
    <div className="rounded-xl border border-border/60 bg-muted/10 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-sm font-semibold">
          {kind === "commodity" ? `${it.name}(${it.key})` : it.key}
        </span>
        {it.stale && <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning">资料已陈旧</span>}
      </div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <span className="text-2xl font-extrabold tracking-tight tabular-nums">{fmtNum(it.price, kind === "dram" ? 3 : 0)}</span>
        <span className="text-xs text-muted-foreground">{it.unit}</span>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
        <span className={cn("font-mono", tone(it.chg1))}>较上一数据点 {fmtPct(it.chg1)}</span>
        <span className={cn("font-mono", tone(it.chg7))}>约 7 日 {fmtPct(it.chg7)}</span>
        <span className={cn("font-mono", tone(it.chg30))}>约 30 日 {fmtPct(it.chg30)}</span>
      </div>
      <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground/80">
        {kind === "commodity" ? <>用途：{it.detail}</> : <>{it.detail}{it.repo && <> · 社区仓 {it.repo}</>}</>}
      </p>
      <p className="text-[11px] text-muted-foreground/60">
        资料期 {it.date || "—"}
        {it.ageDays != null && `（距今 ${it.ageDays} 天）`}
        {it.points != null && ` · 序列 ${it.points} 点`}
        {it.spanFrom && it.spanTo && ` ${it.spanFrom}..${it.spanTo}`}
      </p>
      {it.droppedRows != null && <p className="mt-0.5 text-[11px] text-muted-foreground/60">已丢弃不合法行 {it.droppedRows} 条（日期或价格不合格）</p>}
      {it.skipped.map((s, i) => (
        <p key={i} className="mt-0.5 text-[11px] text-warning">⚠️ {s}</p>
      ))}
    </div>
  );
}

/** 失败卡：品类 + 本轮原因。失败就是失败，不显示成 0。 */
function ErrCard({ e }: { e: { key: string; msg: string } }) {
  return (
    <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
      <div className="font-mono text-sm font-semibold">{e.key || "未知项"}</div>
      <p className="mt-1.5 flex items-start gap-1.5 text-xs text-destructive">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> 本轮抓取失败：{e.msg}
      </p>
      <p className="mt-1 text-[11px] text-muted-foreground/60">失败就是失败，不显示成 0。</p>
    </div>
  );
}

interface SpotViewProps extends ViewProps<SpotData> { kind: "commodity" | "dram" }

function SpotView({ data, gap, loading, onRefresh, kind }: SpotViewProps) {
  const intro = kind === "commodity"
    ? "沪铜 / 沪锡 / 沪铝 / 沪镍 / 工业硅的连续合约收盘（新浪期货，akshare 转接）—— PCB 铜箔、焊料、液冷与结构件的上游原料。"
    : "DDR5 / DDR4 / NAND_TLC 现货均价 —— 社区转录的 DRAMeXchange 存档，不是官方一手；是 HBM 的影子指标，不是 HBM 价格。";
  if (gap) return <div><ThermoHeader intro={intro} data={data} loading={loading} onRefresh={onRefresh} /><GapAlert gap={gap} /></div>;
  if (!data) return <div><ThermoHeader intro={intro} data={null} loading={loading} onRefresh={onRefresh} /><p role="status" className="py-6 text-center text-sm text-muted-foreground/70">{loading ? "正在取…" : "还没有数据，点上方「刷新」拉取。"}</p></div>;

  const failed = data.status === "failed" && data.items.length === 0;
  const errs = itemErrors(data.errors);
  // DRAM 的失败按品类归位成卡（DDR5 / DDR4 各一张）；大宗的失败原因走文字行
  const errCards = kind === "dram" ? errs.filter((e) => e.key) : [];
  const errNotes = kind === "dram" ? errs.filter((e) => !e.key).map((e) => e.msg) : data.errors;
  const failReason = data.reason || data.degraded
    || [...errNotes, ...errCards.map((e) => `${e.key}：${e.msg}`)].join("；")
    || "取数层没有给出原因";
  return (
    <div>
      <ThermoHeader intro={intro} data={data} loading={loading} onRefresh={onRefresh} />
      {failed && (
        <p role="alert" className="mb-3 flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> 没取到：{failReason}
        </p>
      )}
      <MetaNotes degraded={failed ? null : data.degraded} notes={errNotes} />
      {data.items.length > 0 ? (
        <>
          <p className="mb-2 text-[11px] text-muted-foreground/70">来源：{data.source || "见证据"} · 价格为连续合约收盘 / 现货均价，口径见下方护栏</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {data.items.map((it) => <SpotCardView key={it.key} it={it} kind={kind} />)}
            {errCards.map((e) => <ErrCard key={e.key} e={e} />)}
          </div>
        </>
      ) : errCards.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {errCards.map((e) => <ErrCard key={e.key} e={e} />)}
        </div>
      ) : !failed ? (
        <NoRows hasReason={!!data.degraded || errNotes.length > 0} />
      ) : null}
      <GuardBox guard={data.guard} />
    </div>
  );
}

export function CommodityView(props: ViewProps<SpotData>) {
  return <SpotView {...props} kind="commodity" />;
}

export function DramView(props: ViewProps<SpotData>) {
  return <SpotView {...props} kind="dram" />;
}

/* ────────────────────────── 容器面板（直连取数） ────────────────────────── */

export function TwRevenuePanel() {
  const t = useThermo("tw_monthly_revenue", twRevenueFromEnvelope);
  return <TwRevenueView data={t.data} gap={t.gap} loading={t.loading} onRefresh={t.refresh} />;
}

export function CommodityPanel() {
  const t = useThermo("cn_commodity_futures", commodityFromEnvelope);
  return <CommodityView data={t.data} gap={t.gap} loading={t.loading} onRefresh={t.refresh} />;
}

export function DramPanel() {
  const t = useThermo("dram_spot_thermo", dramFromEnvelope);
  return <DramView data={t.data} gap={t.gap} loading={t.loading} onRefresh={t.refresh} />;
}
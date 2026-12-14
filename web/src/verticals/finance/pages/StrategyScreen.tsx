import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, FileText, Filter, ListChecks, Minus, Plus, RefreshCw, SearchX, X } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { GlassCard } from "@/components/ui/GlassCard";
import { useWatchWorkspace } from "@/hooks/useWatchWorkspace";
import { hydrateWatch } from "@/lib/watchlist";
import { backend, ApiError } from "@/lib/backend";
import { PAGE_SIZE, UNIVERSES, type UniverseId } from "@/lib/candidates";
import {
  DIMS, REGIONS, STATE_META, VERDICT_TABS, formError, parseStoredForm, rowsOfTab, rulesToForm, savedStrategyFrom, strategyQuery,
  type CheckState, type SavedStrategy, type StrategyForm, type StrategyRow, type StrategyRules, type StrategyRulesImport, type StrategyScreenResult,
} from "@/lib/strategy";
import { shortTime } from "@/lib/chatSources";
import { storageGet, storageSet } from "@/lib/storage";
import { PERSONAL_TRADES_TO_AI } from "@/lib/brand";
import { useAiPage } from "../../../core/ai/pageContext";
import { cn } from "@/lib/utils";

const BTN = "inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50";
const INPUT = "w-full min-w-0 rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-sm tabular-nums";
const FORM_KEY = "vr-strategy-screen-form";
const RESULT_TABS = [...VERDICT_TABS, { key: "unprocessed" as const, label: "未深筛" }];
const LEDGER_LINK: Record<string, { to: string; label: string }> = { watch: { to: "/my-stocks?tab=watch", label: "自选股" }, position: { to: "/my-stocks?tab=hold", label: "我的持仓" } };

const num = (v: number | null | undefined, digits = 2, suffix = ""): string =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${Number.isInteger(v) ? v : v.toFixed(digits)}${suffix}`;

/** 数字门槛字段(界面范围与后端 parseStrategyRules 的钳制一致;可关的两道门单独渲染) */
const NUMS: { key: string; label: string; unit?: string; hint?: string }[] = [
  { key: "div_yield_min", label: "税前股息率(TTM)下限", unit: "%" },
  { key: "spread_min_pp", label: "税后利差(− 10 年国债)下限", unit: "个百分点" },
  { key: "div_years_min", label: "连续分红 ≥", unit: "年" },
  { key: "payout_min_pct", label: "分红率下限", unit: "%" },
  { key: "cfo_years_min", label: "经营现金流为正 ≥", unit: "年" },
  { key: "cfo_np_min", label: "现金流 / 净利润下限" },
  { key: "amount_min_yi", label: "当天成交额下限", unit: "亿元", hint: "盘中会变" },
  { key: "dividend_tax_pct", label: "假定税率(算税后股息率)", unit: "%" },
  { key: "top_n", label: "取前 N 只", unit: "只" },
  { key: "deep_cap", label: "深筛上限", unit: "只", hint: "超出的标的列在未深筛分组" },
];

function StateIcon({ state }: { state: CheckState }) {
  const Icon = state === "met" ? Check : state === "unmet" ? X : Minus;
  return <Icon aria-hidden className="h-3 w-3 shrink-0" />;
}

function StateChip({ state, shown }: { state: CheckState; shown?: string }) {
  const meta = STATE_META[state];
  return <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] leading-4", meta.tone)}>
    <StateIcon state={state} />{meta.label}{shown ? <span className="text-muted-foreground">· {shown}</span> : null}
  </span>;
}

/** 策略筛选登记给 AI 的上下文(单独拿出来便于测试:范围是「我的持仓」时名单和逐只结果都不发) */
export function strategyScreenAiContext(data: StrategyScreenResult | null): string {
  if (!data) return "策略筛选:还没有结果。";
  const privateRows = data.universe.id === "position" && !PERSONAL_TRADES_TO_AI;
  const head = `策略筛选(按用户设定的框架逐只核门槛、打分,供复核,不是买卖建议):范围 ${data.universe.label} 共 ${data.universe.size} 只(${data.universe.source});`
    + `基准 10 年国债 ${data.benchmark.bond_10y === null ? "没取到(利差记缺数据)" : `${num(data.benchmark.bond_10y)}%`}${data.benchmark.as_of ? `(${data.benchmark.as_of})` : ""};`
    + `深筛 ${data.deep.done}/${data.deep.attempted} 只(上限 ${data.deep.cap}${data.deep.truncated ? ",有截断" : ""})。\n`
    + `全部满足 ${data.counts.met} 只,有缺数据 ${data.counts.missing} 只,有不满足 ${data.counts.unmet} 只。`
    + (privateRows ? "" : `\n全部门槛满足、按总分排前的 ${data.top.length} 只:${data.top.join("、") || "无"}。`) + "\n";
  if (privateRows) return head + "范围是用户自己的持仓,按产品规则名单、逐只结果和缺口不发给 AI,请用户在页面上查看。";
  const rows = (["met", "missing"] as const).map((k) => {
    const list = rowsOfTab(data.rows, k).slice(0, 80);
    if (!list.length) return "";
    const detail = list.map((r) => {
      const notMet = r.gates.filter((g) => g.state !== "met").map((g) => `${g.label}=${g.shown}(${STATE_META[g.state].label}${g.need ? `;还差:${g.need}` : ""})`);
      const score = r.total === null ? r.total_shown : `总分 ${r.total_shown}`;
      const stage = r.deep_status === "skipped_limit" ? ";达到上限，未深筛" : "";
      return `${r.symbol} ${r.name}:${score}${stage}${notMet.length ? `;${notMet.join(",")}` : ";门槛全过"}${r.refs?.length ? `;${r.refs.join(";")}` : ""}`;
    }).join("\n");
    return `${k === "met" ? "全部满足" : "有缺数据"}${list.length < data.counts[k] ? `(前 ${list.length} 只)` : ""}:\n${detail}`;
  }).filter(Boolean).join("\n");
  return head + rows + (data.gaps.length ? `\n没取到:${data.gaps.join(";")}` : "");
}

/** 一行:主表一行 + 展开的门槛与打分(每条带算式与来源,可复算) */
function RowDetail({ row }: { row: StrategyRow }) {
  const ind = row.ind;
  return <details className="mt-1 text-xs">
    <summary className="cursor-pointer text-primary hover:underline">门槛与打分</summary>
    <div className="mt-2 space-y-3 rounded-lg border border-border/40 bg-background/40 p-3">
      <div>
        <p className="mb-1 text-[11px] text-muted-foreground">硬门槛(逐条判定;缺数据既不算满足也不算不满足)</p>
        <ul className="space-y-1">
          {row.gates.map((g) => <li key={g.id} className="flex flex-wrap items-center gap-1.5">
            <StateChip state={g.state} />
            <span>{g.label}</span>
            <span className="tabular-nums text-muted-foreground">{g.shown}</span>
            <span className="text-[11px] text-muted-foreground/70">来源:{g.source}{g.source_url && <> · <a href={g.source_url} target="_blank" rel="noreferrer" className="underline">查看公告</a></>}</span>
            {g.need ? <span className="basis-full pl-4 text-[11px] text-muted-foreground/80">{g.need}</span> : null}
          </li>)}
        </ul>
      </div>
      <div>
        <p className="mb-1 text-[11px] text-muted-foreground">各维度得分与算式</p>
        <ul className="space-y-1">
          {row.scores.map((s) => <li key={s.id} className="flex flex-wrap items-baseline gap-1.5">
            <span className="tabular-nums">{s.score === null ? "缺分" : `${num(s.score, 1)} / ${s.weight}`}</span>
            <span>{s.label}</span>
            <span className="text-muted-foreground">{s.score === null ? s.shown : s.formula}</span>
          </li>)}
        </ul>
        {row.missing_dims.length > 0 && <p className="mt-1 text-[11px] text-warning">缺:{row.missing_dims.join("、")}</p>}
      </div>
      {row.refs && row.refs.length > 0 && <div>
        <p className="mb-1 text-[11px] text-muted-foreground">参考口径(标注出来;复核参考,不是门槛判定,不是预测)</p>
        <ul className="space-y-1">
          {row.refs.map((s, i) => <li key={i} className="text-[11px] text-muted-foreground">{s}</li>)}
        </ul>
      </div>}
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-muted-foreground sm:grid-cols-3">
        <span>每股分红(TTM){num(ind.div_dps_ttm)} 元</span>
        <span>分红率{num(ind.payout === null ? null : ind.payout * 100, 1, "%")}</span>
        <span>现金流为正{ind.cfo_years === null ? "—" : `${ind.cfo_years} 年`}</span>
        <span>现金流 / 净利润{num(ind.cfo_np)}</span>
        <span>资产负债率{num(ind.debt_ratio === null ? null : ind.debt_ratio * 100, 1, "%")}</span>
        <span>主营区域{ind.top_region ?? "—"}{ind.top_region_share === null ? "" : `(${num(ind.top_region_share * 100, 0, "%")})`}</span>
        <span>实际控制人 {ind.controller_nature ?? "未核实"}</span>
        <span>总市值{num(ind.market_cap_yi, 0, " 亿")}</span>
        <span>换手率{num(ind.turnover_pct, 2, "%")}</span>
      </div>
    </div>
  </details>;
}

/** 结果区(展示组件,夹具直接渲染):措辞、汇总、分组表、口径、复核清单、风险、ETF 说明、缺口 */
export function StrategyResultsView({ data }: { data: StrategyScreenResult }) {
  const watch = useWatchWorkspace();
  const [groupId, setGroupId] = useState("");
  const groups = watch.data?.groups ?? [];
  const destination = groups.some((group) => group.id === groupId) ? groupId : "";
  const watched = new Set(watch.data?.rows.map((row) => row.symbol));
  type ResultTab = CheckState | "unprocessed";
  const resultTab = (row: StrategyRow): ResultTab => row.deep_status === "skipped_limit" ? "unprocessed" : row.verdict;
  const counts = { met: 0, missing: 0, unmet: 0, unprocessed: 0 };
  for (const row of data.rows) counts[resultTab(row)]++;
  const [tab, setTab] = useState<ResultTab>(() => RESULT_TABS.find((t) => counts[t.key] > 0)?.key ?? "met");
  const [shownCount, setShownCount] = useState(PAGE_SIZE);
  const rows = data.rows.filter((row) => resultTab(row) === tab);
  const positions = new Map(data.top.map((symbol, index) => [symbol, index + 1]));
  const shown = rows.slice(0, shownCount);
  return <div className="space-y-5">
    <GlassCard>
      <p className="mb-3 rounded-lg border border-primary/25 bg-primary/[0.05] px-3 py-2 text-xs leading-5">{data.framing}</p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {RESULT_TABS.map((t) => <button key={t.key} type="button" aria-pressed={tab === t.key}
          onClick={() => { setTab(t.key); setShownCount(PAGE_SIZE); }}
          className={cn("rounded-full border px-3 py-1 text-xs", tab === t.key ? "border-primary/50 bg-primary/10 text-primary" : "border-border/60 text-muted-foreground hover:text-foreground")}>
          {t.label} {counts[t.key]}
        </button>)}
      </div>
      <p className="mb-1 text-xs text-muted-foreground">
        {data.universe.label} 共 {data.universe.size} 只({data.universe.source})
        {data.universe.size > 0 && <>{" · "}基准:10 年国债{data.benchmark.bond_10y === null ? " 没取到(利差记缺数据)" : ` ${num(data.benchmark.bond_10y)}%`}{data.benchmark.as_of ? `(${data.benchmark.as_of})` : ""}</>}
      </p>
      <p className="mb-4 text-xs text-muted-foreground">
        已深筛 {data.deep.done}/{data.deep.attempted} 只 · 上限 {data.deep.cap} 只{data.deep.truncated && ` · ${counts.unprocessed} 只因上限未深筛`}
        {data.benchmark.source ? ` · ${data.benchmark.source}` : ""} · 生成于 {shortTime(data.generated_at)}(北京时间)
      </p>

      <p className="mb-3 text-xs text-muted-foreground">本次排名列出 {data.top.length} 只。纳入条件为全部门槛满足、已深筛且得分覆盖全部启用权重。</p>
      {data.rows.length > 0 && groups.length > 0 && <label className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
        加自选到分组
        <select className="rounded border border-border bg-background px-2 py-1" value={destination} disabled={watch.busy}
          onChange={(e) => setGroupId(e.target.value)}>
          <option value="">未分组</option>
          {groups.map((group) => <option value={group.id} key={group.id}>{group.name}</option>)}
        </select>
      </label>}
      {watch.error && <p role="alert" className="mb-2 text-xs text-destructive">{watch.error} <button type="button" className="underline" onClick={() => void watch.reload()}>重读自选</button></p>}
      {rows.length === 0
        ? <p className="py-6 text-center text-sm text-muted-foreground">
          {data.universe.size > 0 ? "这一组没有。" : `${data.universe.label}里没有可以筛选的 A 股。`}
          {data.universe.size === 0 && LEDGER_LINK[data.universe.id] && <>可以先去 <Link to={LEDGER_LINK[data.universe.id]!.to} className="text-primary hover:underline">{LEDGER_LINK[data.universe.id]!.label}</Link> 加几只。</>}
          {data.gaps.length ? "下面有没取到的,请一并看。" : ""}
        </p>
        : <div className="-mx-2 overflow-x-auto">
          <table className="w-full min-w-max border-collapse text-sm">
            <thead>
              <tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
                <th scope="col" className="px-3 py-2 font-normal">代码</th>
                <th scope="col" className="px-3 py-2 font-normal">简称</th>
                <th scope="col" className="px-3 py-2 font-normal">判定</th>
                <th scope="col" className="px-3 py-2 font-normal">总分</th>
                <th scope="col" className="px-3 py-2 font-normal">现价</th>
                <th scope="col" className="px-3 py-2 font-normal">税前股息率</th>
                <th scope="col" className="px-3 py-2 font-normal">税后利差</th>
                <th scope="col" className="px-3 py-2 font-normal">PE(TTM)</th>
                <th scope="col" className="px-3 py-2 font-normal">PB</th>
                <th scope="col" className="px-3 py-2 font-normal">成交额(亿)</th>
                <th scope="col" className="px-3 py-2 font-normal"><span className="sr-only">明细</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => <tr key={r.symbol} className="border-b border-border/30 align-top last:border-0">
                <td className="px-3 py-2 font-mono text-xs">{r.symbol}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.name || "—"}</td>
                <td className="px-3 py-2">{resultTab(r) === "unprocessed" ? "未深筛" : <StateChip state={r.verdict} />}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{r.total_shown}{positions.has(r.symbol) && <span className="ml-2 text-xs text-primary">第 {positions.get(r.symbol)} 名</span>}</td>
                <td className="px-3 py-2 tabular-nums">{num(r.ind.price)}</td>
                <td className="px-3 py-2 tabular-nums">{num(r.ind.div_yield_ttm, 2, "%")}</td>
                <td className="px-3 py-2 tabular-nums">{num(r.ind.spread_pp)}</td>
                <td className="px-3 py-2 tabular-nums">{num(r.ind.pe_ttm)}</td>
                <td className="px-3 py-2 tabular-nums">{num(r.ind.pb)}</td>
                <td className="px-3 py-2 tabular-nums">{num(r.ind.amount_yi)}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  <RowDetail row={r} />
                  <Link to={`/research?symbol=${encodeURIComponent(r.symbol)}`} className="text-xs text-primary hover:underline">去研究</Link>
                  <button type="button" className="ml-3 rounded border border-border px-2 py-1 text-xs text-primary disabled:text-muted-foreground"
                    aria-label={`${watched.has(r.symbol) ? "已在自选" : "加自选"} ${r.name || r.symbol}`}
                    disabled={!watch.data || watch.busy || watched.has(r.symbol)}
                    onClick={() => void watch.act("add", { symbol: r.symbol, name: r.name, groupId: destination || null }).then((ok) => {
                      if (ok) void hydrateWatch().catch(() => undefined);
                    })}>
                    {watched.has(r.symbol) ? "已在自选" : "＋ 加自选"}
                  </button>
                </td>
              </tr>)}
            </tbody>
          </table>
        </div>}
      {rows.length > shown.length && <div className="mt-3 text-center">
        <button type="button" onClick={() => setShownCount((n) => n + PAGE_SIZE)} className={BTN}>再显示 {Math.min(PAGE_SIZE, rows.length - shown.length)} 只(这一组共 {rows.length} 只)</button>
      </div>}
    </GlassCard>

    <GlassCard>
      <h2 className="mb-2 text-sm font-semibold">口径(每个数怎么来的)</h2>
      <ul className="space-y-1 text-xs text-muted-foreground">{data.calibers.map((c) => <li key={c}>{c}</li>)}</ul>
    </GlassCard>

    <div className="grid gap-5 lg:grid-cols-2">
      <GlassCard>
        <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><ListChecks className="h-4 w-4 text-muted-foreground" />季度复核清单</h2>
        <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">{data.checklist.map((c) => <li key={c}>{c}</li>)}</ol>
      </GlassCard>
      <GlassCard>
        <h2 className="mb-2 text-sm font-semibold">风险(策略框架自带)</h2>
        <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">{data.risks.map((c) => <li key={c}>{c}</li>)}</ul>
        <p className="mt-3 border-t border-border/40 pt-2 text-xs text-muted-foreground">{data.etf_note}</p>
      </GlassCard>
    </div>

    {data.gaps.length > 0 && <GlassCard>
      <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><SearchX className="h-4 w-4 text-muted-foreground" />没取到的({data.gaps.length})</h2>
      <p className="mb-2 text-[11px] text-muted-foreground">没取到的不算「不满足」,也不代表真的不符合;对应门槛与维度记「缺数据」。</p>
      <ul className="space-y-1 text-xs text-muted-foreground">{data.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
    </GlassCard>}

    <GlassCard>
      <h2 className="mb-2 text-sm font-semibold">来源</h2>
      <ul className="space-y-1 text-xs text-muted-foreground">{data.sources.map((s) => <li key={s}>{s}</li>)}</ul>
    </GlassCard>
  </div>;
}

/** 提取结果的一段摘要:关键门槛与权重一眼看完,不必展开下方表单逐项核 */
function RulesSummary({ rules }: { rules: StrategyRules }) {
  const g = rules.gates;
  const gates = [
    `市盈率(TTM)${g.pe_max === null ? " 不设门" : ` ≤ ${num(g.pe_max)}`}`,
    `税前股息率 ≥ ${num(g.div_yield_min)}%`,
    `税后利差 ≥ ${num(g.spread_min_pp)} 个百分点`,
    `连续分红 ≥ ${g.div_years_min} 年`,
    `分红率 ≥ ${num(g.payout_min * 100, 1)}%`,
    `经营现金流为正 ≥ ${g.cfo_years_min} 年`,
    `现金流 / 净利润 ≥ ${num(g.cfo_np_min)}`,
    `资产负债率${g.debt_max === null ? " 不设门" : ` ≤ ${num(g.debt_max * 100, 1)}%`}`,
    `当天成交额 ≥ ${num(g.amount_min_yi)} 亿元`,
    g.regions.length ? `区域 ${g.regions.join(" / ")}` : "不限地区",
    `排除 ST ${g.exclude_st ? "是" : "否"}`,
    `实控人国有 ${g.controller_state ? "是" : "否"}`,
  ];
  return <div className="mt-3 border-t border-border/40 pt-2">
    <p className="text-[11px] text-muted-foreground">硬门槛</p>
    <p className="mt-0.5 leading-5">{gates.join(" · ")}</p>
    <p className="mt-2 text-[11px] text-muted-foreground">打分权重 · 0 表示停用该维度</p>
    <p className="mt-0.5 leading-5">{DIMS.map((d) => `${d.label} ${rules.scoring.weights[d.id]}`).join(" · ")}</p>
    <p className="mt-2 leading-5">取前 {rules.top_n} 只 · 深筛上限 {rules.deep_cap} 只 · 假定税率 {num(rules.scoring.dividend_tax_pct)}%</p>
  </div>;
}

/**
 * 「从策略文档导入」:文档原文交给当前接入的 AI 提取成规则 JSON。
 * 🔴 机器做体力活、人审例外 —— 提取结果只是草稿,用户点「填入表单」才进表单;不自动保存、不自动筛选。
 * 🔴 只交这份策略文档本身;持仓、成交等私人数据不粘进来(AGENTS.md §6.2)。
 */
function RulesImport({ current, onFill }: { current: StrategyForm; onFill: (f: StrategyForm) => void }) {
  const [md, setMd] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<StrategyRulesImport | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);

  const extract = async () => {
    if (active.current || !md.trim()) return;
    const ac = new AbortController();
    active.current = ac;
    setBusy(true); setError(""); setResult(null); setNotice("");
    try {
      const next = await backend.strategyScreenImport(md, ac.signal);
      if (active.current === ac && !ac.signal.aborted) setResult(next);
    } catch (e) {
      // 后端的中文原因原样显示(没接入 AI / 文档超限 / 提取失败都在里面),不吞成「连接失败」
      if (active.current === ac && !ac.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (active.current === ac) { active.current = null; setBusy(false); }
    }
  };

  const fill = () => {
    if (!result) return;
    onFill(rulesToForm(result.rules, current));
    setError("");
    setNotice("规则已带入下方表单,并按既有偏好记住了这份设置;还没有开始筛选 —— 点「开始筛选」才会按它取数。请对照原文核一遍,尤其是下面列出的被改过或按默认填的项。");
  };

  return <details>
    <summary className="cursor-pointer text-sm font-semibold">从策略文档导入</summary>
    <p className="mt-2 text-xs leading-5 text-muted-foreground">
      文档原文交给当前接入的 AI 解析,只提取门槛与权重(不是买卖建议,不含目标价与择时);提取结果要经你点「填入表单」才进下方表单,不会自动保存、也不会自动开始筛选。不要粘持仓、成交等私人数据。
    </p>
    <label className="mt-3 block text-xs text-muted-foreground" htmlFor="strategy-doc">策略文档(Markdown 或纯文本,最多 20 万字符)</label>
    <textarea id="strategy-doc" rows={8} value={md} disabled={busy}
      onChange={(e) => setMd(e.target.value)} placeholder="例:只要市盈率不超过 15 倍、税前股息率 4% 以上的;连续分红 3 年;分红率不低于 30%……"
      className="mt-1 w-full rounded-lg border border-border bg-background/60 px-2.5 py-2 text-xs leading-5" />
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => void extract()} disabled={busy || !md.trim()} className={BTN}>
        <FileText className="h-3.5 w-3.5" />{busy ? "AI 正在提取…" : "提取规则"}
      </button>
      {busy && <button type="button" onClick={() => { active.current?.abort(); active.current = null; setBusy(false); }} className={BTN}>停止等待</button>}
      {result && <button type="button" onClick={fill} className={BTN}>填入表单(尚不筛选)</button>}
    </div>
    {error && <p role="alert" className="mt-2 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">{error}</p>}
    {notice && <p role="status" className="mt-2 text-xs text-muted-foreground">{notice}</p>}
    {result && <div aria-live="polite" className="mt-3 rounded-lg border border-border/40 bg-background/40 p-3 text-xs">
      <p className="text-muted-foreground">提取于 {shortTime(result.extracted_at)}(北京时间)。下面逐条列出被改过或按默认填的项,请对照原文核一遍。</p>
      {result.warnings.length
        ? <ul className="mt-1.5 space-y-1 text-muted-foreground">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        : <p className="mt-1.5 text-muted-foreground">没有要提醒的:每一项都从文档里提出来了。</p>}
      <RulesSummary rules={result.rules} />
    </div>}
  </details>;
}

/**
 * 我的策略:存下来的策略列表 —— 载入表单、覆盖保存、另存为新、删除(展示组件,夹具直接渲染)。
 * 列表存在台账 `strategy` 种类(本机服务,跨浏览器可用);localStorage 只记「本机最近一次用的表单」,两者不互相替代。
 * 🔴 载入只是把表单填好 —— 要点「开始筛选」才取数;存的是筛选参数,不含成交、持仓与成本。
 */
export function StrategyLibrary({ strategies, selectedId, busy, error, nameDraft, setNameDraft, onLoad, onOverwrite, onSaveAs, onDelete }: {
  strategies: SavedStrategy[];
  /** 当前载入 / 正在编辑的策略 id;null = 表单里的条件还不对应任何存过的策略 */
  selectedId: string | null;
  busy: boolean;
  error: string;
  nameDraft: string;
  setNameDraft: (v: string) => void;
  onLoad: (s: SavedStrategy) => void;
  onOverwrite: () => void;
  onSaveAs: () => void;
  onDelete: (id: string) => void;
}) {
  const selected = strategies.find((s) => s.id === selectedId) ?? null;
  return <GlassCard className="mb-5">
    <h2 className="mb-1.5 text-sm font-semibold">我的策略</h2>
    <p className="mb-3 text-xs leading-5 text-muted-foreground">
      把调好的表单存成命名策略,下次直接从列表选取 —— 不用每次重填或重新上传策略文档。策略存在本机服务里,跨浏览器可用;载入只把条件填进下方表单,点「开始筛选」才按它取数。
    </p>
    {strategies.length === 0
      ? <p className="mb-3 rounded-lg border border-border/40 bg-background/40 px-3 py-2 text-xs text-muted-foreground">
        还没有存过的策略:调好下面的表单,起个名字点「另存为新策略」。
      </p>
      : <ul className="mb-3 space-y-1.5">
        {strategies.map((s) => <li key={s.id}
          className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 text-xs",
            selectedId === s.id ? "border-primary/40 bg-primary/[0.05]" : "border-border/40")}>
          <span className="font-medium">{s.name}</span>
          {selectedId === s.id && <span className="rounded-md border border-primary/40 px-1.5 py-0.5 text-[11px] text-primary">正在编辑</span>}
          {s.updated_at && <span className="text-[11px] text-muted-foreground">存于 {shortTime(s.updated_at)}</span>}
          <span className="ml-auto flex items-center gap-1.5">
            <button type="button" onClick={() => onLoad(s)} disabled={busy} className={BTN}>载入</button>
            <button type="button" onClick={() => onDelete(s.id)} disabled={busy} className={BTN}>删除</button>
          </span>
        </li>)}
      </ul>}
    <div className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor="strategy-name-input">策略名称</label>
      <input id="strategy-name-input" type="text" value={nameDraft} maxLength={60} disabled={busy}
        onChange={(e) => setNameDraft(e.target.value)} placeholder="策略名称(例:红利低波)"
        className="w-56 min-w-0 rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-sm" />
      <button type="button" onClick={onSaveAs} disabled={busy || !nameDraft.trim()} className={BTN}>
        <Plus className="h-3.5 w-3.5" />另存为新策略
      </button>
      {selected && <button type="button" onClick={onOverwrite} disabled={busy} className={BTN}>
        <Check className="h-3.5 w-3.5" />覆盖「{selected.name}」
      </button>}
    </div>
    {error && <p role="alert" className="mt-2 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">{error}</p>}
  </GlassCard>;
}

export function StrategyScreen() {
  const [form, setForm] = useState<StrategyForm>(() => parseStoredForm(storageGet(FORM_KEY)));
  const [data, setData] = useState<StrategyScreenResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  // ── 策略列表:台账 `strategy` 种类,本机服务存,跨浏览器可用 ──
  const [saved, setSaved] = useState<SavedStrategy[]>([]);
  const [libError, setLibError] = useState("");
  const [libBusy, setLibBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");

  const reloadSaved = useCallback(async () => {
    try {
      const r = await backend.ledger();
      const list = (r.records.strategy ?? []).map(savedStrategyFrom).filter((s): s is SavedStrategy => s !== null);
      list.sort((a, b) => b.updated_at.localeCompare(a.updated_at)); // 最近存的排前面
      setSaved(list);
      setLibError("");
    } catch (e) {
      setLibError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => { void reloadSaved(); }, [reloadSaved]);

  const update = (next: StrategyForm) => { setForm(next); storageSet(FORM_KEY, JSON.stringify(next)); };
  const setNum = (key: string, v: string) => update({ ...form, [key]: v } as StrategyForm);

  const selected = saved.find((s) => s.id === selectedId) ?? null;

  /** 载入:把存下的表单填进当前表单(同时记进 localStorage);之后改了条件可以覆盖保存回这条 */
  const loadStrategy = (s: SavedStrategy) => {
    update(s.form);
    setSelectedId(s.id);
    setNameDraft(s.name);
    setLibError("");
  };

  const saveAs = async () => {
    const name = nameDraft.trim();
    if (!name) return;
    setLibBusy(true);
    try {
      const rec = await backend.ledgerSave("strategy", { name, form });
      setSelectedId(rec.id);
      setNameDraft(name);
      await reloadSaved();
    } catch (e) { setLibError(`没存上:${e instanceof Error ? e.message : String(e)}`); }
    finally { setLibBusy(false); }
  };

  /** 覆盖:当前表单存回选中的那条(台账更新是整条替换;名称栏改了就是改名) */
  const overwrite = async () => {
    if (!selected) return;
    const name = nameDraft.trim() || selected.name;
    setLibBusy(true);
    try {
      await backend.ledgerSave("strategy", { id: selected.id, name, form });
      setNameDraft(name);
      await reloadSaved();
    } catch (e) { setLibError(`没覆盖上:${e instanceof Error ? e.message : String(e)}`); }
    finally { setLibBusy(false); }
  };

  const removeStrategy = async (id: string) => {
    setLibBusy(true);
    try {
      await backend.ledgerDelete("strategy", id);
      if (selectedId === id) setSelectedId(null);
      await reloadSaved();
    } catch (e) { setLibError(`没删掉:${e instanceof Error ? e.message : String(e)}`); }
    finally { setLibBusy(false); }
  };

  const run = useCallback(async (refresh: boolean) => {
    const bad = formError(form);
    if (bad) { setError(bad); return; }
    const my = ++seq.current;
    setLoading(true);
    setError("");
    try {
      const r = await backend.strategyScreen(strategyQuery(form, refresh));
      if (my !== seq.current) return;
      setData(r);
    } catch (e) {
      if (my === seq.current) setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [form]);

  useAiPage({
    key: "strategy-screen",
    title: "策略筛选",
    context: strategyScreenAiContext(data),
    suggestions: ["总分前几只各自差在哪几个维度", "缺数据的是哪几条没取到、为什么"],
  });

  return <div>
    <PageHeader title="策略筛选"
      subtitle="选择股票范围和规则，逐条复核筛选门槛、得分与数据缺口。得分覆盖全部启用权重后可进入排名。"
      actions={data ? <button type="button" onClick={() => void run(true)} disabled={loading} className={BTN}><RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />{loading ? "取数中…" : "重新取数"}</button> : undefined} />

    <StrategyLibrary strategies={saved} selectedId={selectedId} busy={libBusy} error={libError}
      nameDraft={nameDraft} setNameDraft={setNameDraft}
      onLoad={loadStrategy} onOverwrite={() => void overwrite()} onSaveAs={() => void saveAs()} onDelete={(id) => void removeStrategy(id)} />

    <GlassCard className="mb-5">
      <RulesImport current={form} onFill={update} />
    </GlassCard>

    <GlassCard className="mb-5">
      <form onSubmit={(e) => { e.preventDefault(); if (!loading) void run(false); }} className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1.5">
            <span className="block text-xs text-muted-foreground">范围</span>
            <select value={form.universe} onChange={(e) => update({ ...form, universe: e.target.value as UniverseId })}
              className="rounded-lg border border-border bg-background/60 px-3 py-2 text-sm">
              {UNIVERSES.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
            </select>
          </label>
          <p className="pb-2 text-[11px] text-muted-foreground">先核对 ST、成交额和市盈率，再核对分红、现金流、负债及已启用的地区和实控人条件。</p>
        </div>

        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-xs text-muted-foreground">硬门槛</legend>
          <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            <div className="min-w-0">
              <label className="mb-1.5 inline-flex items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={form.pe_gate} onChange={(e) => update({ ...form, pe_gate: e.target.checked })} />市盈率(TTM)上限
              </label>
              <input type="text" inputMode="decimal" aria-label="市盈率(TTM)上限" placeholder="0.5–200" disabled={!form.pe_gate}
                value={form.pe_gate ? form.pe_max : ""} onChange={(e) => setNum("pe_max", e.target.value)} className={INPUT} />
            </div>
            <div className="min-w-0">
              <label className="mb-1.5 inline-flex items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={form.debt_gate} onChange={(e) => update({ ...form, debt_gate: e.target.checked })} />资产负债率上限
              </label>
              <input type="text" inputMode="decimal" aria-label="资产负债率上限(%)" placeholder="0–100,默认不设门" disabled={!form.debt_gate}
                value={form.debt_gate ? form.debt_max_pct : ""} onChange={(e) => setNum("debt_max_pct", e.target.value)} className={INPUT} />
            </div>
            {NUMS.map((f) => <div key={f.key} className="min-w-0">
              <label className="mb-1.5 block text-xs text-muted-foreground">{f.label}{f.unit ? <span className="ml-1 text-muted-foreground/70">({f.unit})</span> : null}{f.hint ? <span className="ml-1.5 text-[11px] text-muted-foreground/70">{f.hint}</span> : null}</label>
              <input type="text" inputMode="decimal" aria-label={f.label} value={form[f.key as keyof StrategyForm] as string}
                onChange={(e) => setNum(f.key, e.target.value)} className={INPUT} />
            </div>)}
            <div className="min-w-0">
              <span className="mb-1.5 block text-xs text-muted-foreground">主要收入区域（全不选时不限地区）</span>
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                {REGIONS.map((rg) => <label key={rg} className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={form.regions.includes(rg)}
                    onChange={(e) => update({ ...form, regions: e.target.checked ? [...form.regions, rg] : form.regions.filter((x) => x !== rg) })} />
                  {rg}
                </label>)}
              </div>
            </div>
            <div className="min-w-0">
              <span className="mb-1.5 block text-xs text-muted-foreground">负面排除与实控人</span>
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={form.exclude_st} onChange={(e) => update({ ...form, exclude_st: e.target.checked })} />排除 ST / *ST / 退市整理</label>
                <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={form.controller_state} onChange={(e) => update({ ...form, controller_state: e.target.checked })} />实控人须为国资</label>
              </div>
            </div>
          </div>
        </fieldset>

        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-xs text-muted-foreground">打分权重 · 0 表示停用该维度</legend>
          <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            {DIMS.map((d) => <div key={d.id} className="min-w-0">
              <label className="mb-1.5 block text-xs text-muted-foreground">{d.label}{d.id === "reform" ? <span className="ml-1.5 text-[11px] text-muted-foreground/70">(没有数据源,恒缺分)</span> : null}</label>
              <input type="text" inputMode="numeric" aria-label={`${d.label}权重`} value={form.weights[d.id]}
                onChange={(e) => update({ ...form, weights: { ...form.weights, [d.id]: e.target.value } })} className={INPUT} />
            </div>)}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <p className="text-[11px] leading-5 text-muted-foreground">没取到的写原因、记「缺数据」,不显示成 0;成交额为 0(停牌或开盘前)也记缺数据。</p>
          <button type="submit" disabled={loading}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-primary/15 px-4 py-2 text-sm font-medium text-primary ring-1 ring-primary/30 hover:bg-primary/25 disabled:opacity-50">
            <Filter className="h-4 w-4" />{loading ? "筛选中…" : "开始筛选"}
          </button>
        </div>
      </form>
    </GlassCard>

    {error && <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive">{error}</p>}
    {loading && !data && <p role="status" className="mb-4 text-sm text-muted-foreground">正在筛选…批量行情很快,深筛每只 6 个端点,第一次可能要一两分钟。</p>}

    {data && <StrategyResultsView key={data.generated_at} data={data} />}
  </div>;
}

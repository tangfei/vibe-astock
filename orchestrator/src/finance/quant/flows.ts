/**
 * 量化研究 · 资金与杠杆动向:三块各自标注数据日,取不到的块写明原因,不填 0。
 *   ① 两融(em_market_margin {days:250},一次调用):最新一行 + 最近 5 / 20 行融资净买入合计;
 *      融资余额占流通市值比的分位与拥挤页同一口径(样本 < 60 不给分位)。T 日数据 T+1 发布。
 *   ② 龙虎榜(em_daily_dragon_tiger {trade_date: 营业日}):按净买排序前 10;机构席位净额信封没暴露 → 写明,不造。
 *   ③ ETF 份额(etf_shares):沪市缺省日 D → tradeWindow 枚举上一交易日 → 再取 D−1 → 按代码 join;
 *      质量门:前一日份额 ≤ 0 或 |变化| > 150% → 「份额异常,疑似拆分或数据问题」进 excluded,不进 rows;
 *      深市只有当日快照:只给家数 + 「变化率从上线日累计」。
 * 不荐股:只描述已发生的资金与杠杆现象,不给买卖建议;方向读数(条件命中率)是历史同结构日子的
 * 次日上涨频率,算式见 calc/SPEC.md §2e,web 量化研究页统一渲染 —— 历史频率读数,不是买卖建议。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { failedNote, SCHEDULE_TZ } from "../schedule.ts";
import { roundTo, tradeWindow } from "../shortline/history.ts";
import { evsOf, grab, num, numAt, okOf, periodAt, quantPercentile, QUANT_MIN_SAMPLES, whyOf, type Envelope, type Got } from "./envelope.ts";

// ── 三层钉死的视图结果接口(orchestrator 实现、web viewTypes.ts 照抄、整合层核对一致)──
export interface FlowsMargin {
  available: boolean; reason: string | null; data_date: string | null;
  latest: { rzrqye: number | null; rzye: number | null; rqye: number | null; rzjme: number | null; rzye_float_pct: number | null } | null;
  rzjme_5d: number | null; rzjme_20d: number | null;
  float_pct_percentile: number | null; float_pct_sample_days: number; float_pct_sample_note: string | null;
  series_days: number;
}
export interface FlowsLhb {
  available: boolean; reason: string | null; date: string | null; count: number | null;
  /** net_buy 元(信封逐条是万元,这里已 ×1e4 换算,和 marketReview.parseDragon 同一先例);change_pct 当日涨跌幅 %(信封 dragon_tiger_market_change_pct,没给 = null 不造) */
  top: { code: string; name: string; net_buy: number | null; change_pct: number | null; reason: string | null }[];
  inst_note: string | null;
}
export interface FlowsEtf {
  available: boolean; reason: string | null; date: string | null; prev_date: string | null;
  rows: { code: string; name: string; shares_10k: number; prev_shares_10k: number; change_pct: number }[];
  excluded: { code: string; name: string; reason: string }[];
  coverage: number | null;
  sz: { available: boolean; reason: string | null; count: number | null; note: string };
}
export interface FlowsResult {
  date: string; available: boolean; reason: string | null;
  margin: FlowsMargin; lhb: FlowsLhb; etf: FlowsEtf;
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}

/** 两融历史窗口(交易日):端点参数 days */
export const MARGIN_DAYS = 250;
/** 龙虎榜按净买排序取前几条;ETF 份额变化榜取前几条 */
const LHB_TOP = 10;
const ETF_TOP = 20;
/** |份额变化 %| 超过它 → 疑似拆分或数据问题,进 excluded 不进 rows */
const ETF_CHANGE_MAX = 150;
/** 元 → 亿元(展示用) */
const YI = 1e8;

export const FLOWS_SOURCE = "东财两融历史汇总(em_market_margin)+ 东财全市场龙虎榜(em_daily_dragon_tiger)+ 交易所 ETF 份额(etf_shares:沪市按日归档 / 深交所当日快照)";
export const FLOWS_NOTE = "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);三块各自标注数据日:两融 T+1 发布、龙虎榜与 ETF 份额 T 日盘后;取不到的块写明原因,不填 0。只描述已发生的资金与杠杆现象;历史频率读数,不是买卖建议。";
export const FLOWS_TIMELINESS = "两融余额 T 日数据 T+1 发布(最新一条通常是上一个交易日);龙虎榜与沪市 ETF 份额 T 日盘后发布;深市 ETF 只有当日快照(T 日晚为预估、T+1 早为确认值)。页面默认读缓存(各源缓存上限 1 小时),refresh=1 现取。";

/** 固定缺口清单 */
export const FLOWS_GAPS: readonly string[] = [
  "深市 ETF 份额只有快照,变化率从上线日起累计",
  "ETF 净申购金额估算需要净值源,二期",
  "个股两融买入净排名、大宗交易日榜、席位聚合 = 二期",
  "两融账户数发布频率未验证,MVP 不进",
  "北向资金同拥挤页缺口①",
  "三榜数据日不同:两融 T+1 发布、龙虎榜与 ETF 份额 T 日盘后,逐块标注数据日",
];
/** 机构席位净额:信封没暴露就写这句,不造(个股明细在 em_dragon_tiger) */
const INST_NOTE = "机构席位净额未暴露,个股明细看 em_dragon_tiger";
const SZ_NOTE = "深市只有快照,变化率从上线日累计";
const ETF_BAD_NOTE = "份额异常,疑似拆分或数据问题";

// ── 两融 ──
interface MarginRow { date: string; rzrqye: number | null; rzjme: number | null; float_pct: number | null }
/** 逐日行:record_key = margin|<日期>(margin|latest 是最新一行的补充字段,不算逐日行) */
function marginRowsOf(env: Envelope | null): MarginRow[] {
  const evs = evsOf(env);
  const dates = new Set<string>();
  for (const e of evs) {
    if (typeof e.record_key !== "string" || !e.record_key.startsWith("margin|")) continue;
    const d = e.record_key.slice("margin|".length);
    if (d && d !== "latest") dates.add(d);
  }
  return [...dates].sort().map((d) => ({
    date: d,
    rzrqye: numAt(evs, "market_margin_balance", `margin|${d}`),
    rzjme: numAt(evs, "market_financing_net_buy", `margin|${d}`),
    float_pct: numAt(evs, "market_financing_float_pct", `margin|${d}`),
  }));
}
/** 最近 n 行合计:按行取,不足 n 行、或这 n 行里有净买入缺值都给 null
 *  (先滤掉缺值再凑 n 个,窗口会悄悄跨到 n 个交易日以上;几行的和冒充 5 日 / 20 日累计就是造数) */
function sumLastRows(rows: MarginRow[], n: number): number | null {
  if (rows.length < n) return null;
  let sum = 0;
  for (const r of rows.slice(-n)) {
    if (r.rzjme === null) return null;
    sum += r.rzjme;
  }
  return roundTo(sum, 2);
}

function marginBlock(got: Got): FlowsMargin {
  const evs = evsOf(got.env);
  const rows = okOf(got) ? marginRowsOf(got.env) : [];
  const dataDate = rows.length ? rows[rows.length - 1]!.date : null;
  const last = rows.length ? rows[rows.length - 1]! : null;
  const latest = last ? {
    rzrqye: last.rzrqye,
    rzye: numAt(evs, "market_financing_balance", "margin|latest"),
    rqye: numAt(evs, "market_short_balance", "margin|latest"),
    rzjme: last.rzjme,
    rzye_float_pct: numAt(evs, "market_financing_float_pct", "margin|latest"),
  } : null;
  // 占比分位:最新值在逐日序列(除最新一行)里的分位,口径同拥挤页。信封现在只暴露最新一行的占比 ——
  // 逐日序列是 0 条,分位如实给 null + 说明,不拿最新值自己跟自己比。
  // 只数真有占比的天数:占比没暴露的日子不算样本,样本数才有「N 天占比历史」的意思。
  const hist = rows.filter((r) => r.date !== dataDate).map((r) => r.float_pct).filter((v): v is number => v !== null);
  const available = okOf(got) && dataDate !== null;
  const fpNote = hist.length < QUANT_MIN_SAMPLES
    ? `样本不足(N=${hist.length}):${hist.length ? "逐日占比序列从取数层暴露日起累计" : "信封只暴露最新一行的占比,逐日序列还没有"}`
    : null;
  return {
    available,
    reason: available ? null : okOf(got) ? "信封里没有逐日两融行" : whyOf(got),
    data_date: dataDate,
    latest,
    rzjme_5d: available ? sumLastRows(rows, 5) : null,
    rzjme_20d: available ? sumLastRows(rows, 20) : null,
    float_pct_percentile: available ? quantPercentile(latest?.rzye_float_pct ?? null, hist) : null,
    float_pct_sample_days: hist.length,
    float_pct_sample_note: available ? fpNote : null,
    series_days: rows.length,
  };
}

// ── 龙虎榜 ──
function lhbBlock(got: Got, tradeDate: string): FlowsLhb {
  const evs = evsOf(got.env);
  const ok = okOf(got);
  const count = ok ? (numAt(evs, "dragon_tiger_market_stocks") ?? numAt(evs, "dragon_tiger_market_count")) : null;
  // 逐条:record_key = "代码|原因",note = "代码 名称:原因";净买信封单位是万元 → ×1e4 换成元
  // (视图按元展示,marketReview.parseDragon 同一先例);逐条涨跌幅读 dragon_tiger_market_change_pct(%),
  // 映射层没暴露就是 null,不造。信封逐条没有换手率字段,这页也不摆换手率列。
  const entries: FlowsLhb["top"] = [];
  if (ok) {
    for (const e of evs) {
      if (e.field !== "dragon_tiger_market_net_buy" || typeof e.record_key !== "string") continue;
      const rk = e.record_key;
      const note = typeof e.note === "string" ? e.note : "";
      const sp = note.indexOf(" ");
      const code = sp > 0 ? note.slice(0, sp) : rk.split("|")[0]!;
      let name = "";
      let reason: string | null = null;
      const ci = note.indexOf(":");
      if (ci > 0 && sp > 0) { name = note.slice(sp + 1, ci); reason = note.slice(ci + 1) || null; }
      else if (sp > 0) name = note.slice(sp + 1);
      if (!reason && rk.includes("|")) reason = rk.slice(rk.indexOf("|") + 1) || null;
      const nb = num(e.value);
      entries.push({ code, name, net_buy: nb === null ? null : nb * 1e4, change_pct: numAt(evs, "dragon_tiger_market_change_pct", rk), reason });
    }
  }
  entries.sort((a, b) => (b.net_buy ?? -Infinity) - (a.net_buy ?? -Infinity));
  const instExposed = evs.some((e) => typeof e.field === "string" && /inst/i.test(e.field));
  const available = ok && (count ?? 0) > 0;
  return {
    available,
    reason: available ? null : ok ? failedNote(got.env) || "没有上榜记录" : whyOf(got),
    date: ok ? (periodAt(evs, "dragon_tiger_market_count") ?? tradeDate) : null,
    count,
    top: entries.slice(0, LHB_TOP),
    inst_note: instExposed ? null : INST_NOTE,
  };
}

// ── ETF 份额 ──
interface EtfShare { code: string; name: string; shares: number | null }
interface EtfInfo { shares: Map<string, EtfShare>; day: string | null; count: number | null }
const emptyInfo = (): EtfInfo => ({ shares: new Map(), day: null, count: null });
/** 信封 → 份额表:etf_shares 的 record_key = "交易所:代码",note = 名称;数据日在 etf_count 证据的 period 上 */
function etfInfoOf(env: Envelope | null): EtfInfo {
  const evs = evsOf(env);
  const shares = new Map<string, EtfShare>();
  for (const e of evs) {
    if (e.field !== "etf_shares" || typeof e.record_key !== "string") continue;
    const i = e.record_key.indexOf(":");
    if (i < 0) continue;
    const code = e.record_key.slice(i + 1);
    const note = typeof e.note === "string" ? e.note : "";
    shares.set(code, { code, name: note.split(";")[0] || code, shares: num(e.value) });
  }
  return { shares, day: periodAt(evs, "etf_count"), count: numAt(evs, "etf_count") };
}

async function etfBlock(ctx: ServiceContext, cons: Consistency, signal: AbortSignal): Promise<FlowsEtf> {
  const [cur, sz] = await Promise.all([
    grab(ctx, { endpoint: "etf_shares", args: { exchange: "SH" }, consistency: cons }, signal),
    grab(ctx, { endpoint: "etf_shares", args: { exchange: "SZ" }, consistency: cons }, signal),
  ]);
  const curInfo = okOf(cur) ? etfInfoOf(cur.env) : emptyInfo();
  const szInfo = okOf(sz) ? etfInfoOf(sz.env) : emptyInfo();
  // 沪市缺省日 = D;枚举 D 之前的交易日 → 再取 D−1 的归档 → 按代码 join
  let prevDate: string | null = null;
  let windowGap: string | null = null;
  if (okOf(cur) && curInfo.day) {
    const w = await tradeWindow(ctx, curInfo.day, 2, signal);
    windowGap = w.gap;
    prevDate = w.window.length > 1 ? w.window[0]! : null;
  }
  const prevGot = okOf(cur) && prevDate ? await grab(ctx, { endpoint: "etf_shares", args: { date: prevDate, exchange: "SH" }, consistency: cons }, signal) : null;
  const prevInfo = prevGot && okOf(prevGot) ? etfInfoOf(prevGot.env) : null;

  const rows: FlowsEtf["rows"] = [];
  const excluded: FlowsEtf["excluded"] = [];
  let joined = 0;
  if (prevInfo) {
    for (const [code, c] of curInfo.shares) {
      const p = prevInfo.shares.get(code);
      if (!p || p.shares === null || c.shares === null) continue;   // 没 join 上或份额没给 → 不进分子,不造
      joined += 1;
      const change = roundTo((c.shares / p.shares - 1) * 100, 2);
      if (p.shares <= 0 || Math.abs(change) > ETF_CHANGE_MAX) excluded.push({ code, name: c.name, reason: ETF_BAD_NOTE });
      else rows.push({ code, name: c.name, shares_10k: c.shares, prev_shares_10k: p.shares, change_pct: change });
    }
  }
  rows.sort((a, b) => Math.abs(b.change_pct) - Math.abs(a.change_pct) || a.code.localeCompare(b.code));

  const reason = !okOf(cur) ? `沪市 ETF 份额没取到(${whyOf(cur)})`
    : !curInfo.day ? "信封没给出 ETF 份额的数据日,列不出前一个交易日"
    : windowGap ? `前一个交易日列不出来(${windowGap}),份额变化没算`
    : !prevDate ? "交易窗口里只有当日一个日子,列不出前一个交易日,份额变化没算"
    : !prevInfo ? `上一交易日(${prevDate})的份额没取到(${prevGot ? whyOf(prevGot) : "没去取"})`
    : joined === 0 ? "相邻两个交易日的份额证据没 join 上同一只 ETF(份额证据只给前 30)"
    : null;
  return {
    available: reason === null,
    reason,
    date: okOf(cur) ? curInfo.day : null,
    prev_date: prevInfo ? prevInfo.day : null,
    rows: rows.slice(0, ETF_TOP),
    excluded,
    // 分母 = 这次真给出份额证据的沪市 ETF 只数(shares 证据有上限,拿 etf_count 的全市场只数当分母会结构性偏低)
    coverage: okOf(cur) && prevInfo && curInfo.shares.size ? roundTo(joined / curInfo.shares.size, 3) : null,
    sz: { available: okOf(sz), reason: okOf(sz) ? null : whyOf(sz), count: szInfo.count, note: SZ_NOTE },
  };
}

/** 一段话:每块取到了什么就说什么;取不到的块不写,不拿 0 冒充 */
function summarizeFlows(date: string, margin: FlowsMargin, lhb: FlowsLhb, etf: FlowsEtf): string {
  const bits: string[] = [];
  if (margin.available) {
    const l = margin.latest;
    const parts: string[] = [];
    if (l?.rzye != null) parts.push(`融资余额 ${roundTo(l.rzye / YI, 1)} 亿元`);
    if (l?.rzye_float_pct != null) parts.push(`占流通市值 ${l.rzye_float_pct}%`);
    if (margin.rzjme_5d != null) parts.push(`5 日融资净买入 ${roundTo(margin.rzjme_5d / YI, 1)} 亿元`);
    bits.push(`两融(数据日 ${margin.data_date})${parts.length ? `:${parts.join("、")}` : ":最新一行没取到"}`);
  }
  if (lhb.available) {
    const first = lhb.top.find((t) => t.net_buy !== null);
    bits.push(`龙虎榜 ${lhb.count ?? "—"} 家上榜${first && first.net_buy !== null ? `,净买额最大 ${first.code} ${first.name}(${roundTo(first.net_buy / YI, 2)} 亿元)` : ""}`);
  }
  if (etf.available && etf.rows.length) {
    const r0 = etf.rows[0]!;
    bits.push(`沪市 ETF 份额变化最大 ${r0.code} ${r0.name}(${r0.change_pct > 0 ? "+" : ""}${r0.change_pct}%)`);
  }
  return bits.length ? `${date}:${bits.join(";")}。` : `${date}:两融 / 龙虎榜 / ETF 份额三块都没取到(原因见各块 reason 与缺口清单)。`;
}

export async function quantFlows(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<FlowsResult> {
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const cons: Consistency = query.refresh === "1" ? { mode: "fresh" } : { mode: "prefer_cache" };
  const tradeDate = localClock(now, SCHEDULE_TZ).day;
  const [marginGot, lhbGot, etf] = await Promise.all([
    grab(ctx, { endpoint: "em_market_margin", args: { days: MARGIN_DAYS }, consistency: cons }, signal),
    grab(ctx, { endpoint: "em_daily_dragon_tiger", args: { trade_date: tradeDate }, consistency: cons }, signal),
    etfBlock(ctx, cons, signal),
  ]);
  const margin = marginBlock(marginGot);
  const lhb = lhbBlock(lhbGot, tradeDate);
  const available = margin.available || lhb.available || etf.available;
  const reason = available ? null : [margin.reason, lhb.reason, etf.reason].filter(Boolean).join(";") || "三块都没取到";
  return {
    date: tradeDate, available, reason, margin, lhb, etf,
    gaps: [...FLOWS_GAPS],
    summary: summarizeFlows(tradeDate, margin, lhb, etf),
    note: FLOWS_NOTE, timeliness: FLOWS_TIMELINESS, source: FLOWS_SOURCE, generated_at: now.toISOString(),
  };
}
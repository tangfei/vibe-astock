/**
 * 个股资金流 · 今日榜(资金流向 tab 的「个股」子视图):东财个股主力净额榜,流入前十 / 流出前十。
 *
 * 🔴 备源接线(2026-12-11 push2/clist 成片故障):**每头独立**回退 —— 某头的主端点 em_stock_fund_flow_rank
 *    失败(抛错或信封 failed)→ 换腾讯备源 tx_stock_fund_flow_rank(direction / top_n 同传);
 *    成功的那头在 source / note / timeliness 如实写腾讯口径(zljlr = 超大 + 大单,逐笔 ≥ 20 万元或 ≥ 6 万股;
 *    与东财 f62 实测近乎一致但非同源;行业 = 腾讯没有 f100 → 「缺行业」badge),一头主一头备照实说;
 *    两头都失败 → 维持缺口行为(逐条写原因,不填 0)。主通道成功时三个声明字符串一字不变。
 *
 * 🔴 时效接线与板块资金流(board_flow.ts)同款:快照是**测出来**的(fetchEndpoint 回 fetched_at / cached),
 *    换算成北京时间时刻与已过的分钟数写进结果;东财页面自带的分钟级延迟和「5 分钟内复用快照、
 *    refresh=1 强制现取」写进 timeliness 声明。拿旧数据不说是旧的等于骗人,所以页面必须把快照时刻显示出来。
 *
 * 主力净额 = 超大单 + 大单净流入(元,东财 f62),盘中口径;净占比、涨跌幅、价、成交额、总市值同榜给出。
 * 主力净额没读到的个股不进榜(记「缺」,不填 0);两头榜各取各的 —— 一头失败另一头仍显示,缺口逐条写明原因。
 * 榜是已发生的资金流读数,不是预测、不是推荐。全市场口径,不等于某一只标的的买卖。
 *
 * 🔴 这一页是**当下口径**的读数:不认复盘日期(查询里带 date 也忽略)。只读,不写盘。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote } from "../schedule.ts";
import { noteOf, timeOf } from "./history.ts";
import { LIVE_MAX_AGE_MS } from "./sector_heat.ts";

/** 流入 / 流出各列几只 */
export const STOCK_FLOW_TOP = 10;
/** 每方向向上游要前多少只:榜端点每方向 1 次请求就是全榜前 100(pz=200 上游实际每页只回 100,分页纪律在取数层) */
export const STOCK_FLOW_TOP_N = 100;

export const STOCK_FLOW_SOURCE = "东财个股主力净额榜(em_stock_fund_flow_rank:沪深京 A 股 · 主力净额排序 · 页面自带分钟级延迟)";
export const STOCK_FLOW_NOTE =
  "主力净额 = 超大单 + 大单净流入(元,东财 f62);净占比 = 主力净额占个股成交额的比例(%);涨跌幅 / 最新价 / 成交额 / 总市值同榜给出,行业为东财 f100 口径。" +
  "流入前十 / 流出前十各按主力净额排;主力净额没读到的个股不进榜(记「缺」,不填 0)。" +
  "榜描述已发生的资金流读数,不是预测、不是推荐。";
export const STOCK_FLOW_TIMELINESS =
  "东财资金流页面本身有分钟级延迟;快照 5 分钟内复用(端点自带 5 分钟缓存上限;页面刷新不强制重取),refresh=1 强制现取。" +
  "快照时刻(北京时间)与已过的分钟数写在结果里,读数要和时效一起看。这一页是当下口径,不随复盘日期变。";

// ── 备源:腾讯 getBoardRankList(tx_stock_fund_flow_rank,主端点 em_stock_fund_flow_rank 的备源) ──
//: 零鉴权;direction / top_n 与主端点同传(≤ 200 单请求)。口径:zljlr = 超大 + 大单(万元 × 1e4 → 元),
//  逐笔口径:单笔 ≥ 20 万元或 ≥ 6 万股判为主力;与东财 f62 实测近乎一致但**非同源**;行业 = 腾讯没有 f100。
const STOCK_FLOW_BACKUP_ENDPOINT = "tx_stock_fund_flow_rank";

const STOCK_FLOW_TX_CALIBER =
  "主力净额 = zljlr(超大单 + 大单;逐笔口径:单笔 ≥ 20 万元或 ≥ 6 万股判为主力),万元 × 1e4 → 元;" +
  "与东财 f62 实测近乎一致但非同源;行业 = 腾讯没有 f100 → 「缺行业」badge;北交所 zljlr=0 照实;分钟级延迟。";

export interface StockFlowRow {
  rank: number;
  code: string;
  name: string;
  /** 行业(东财 f100,申万式二 / 三级);没读到是 null,页面打 badge 不留空 */
  industry: string | null;
  /** 主力净额(元,超大单 + 大单净流入);进榜的都是读到了的 */
  main_net: number;
  /** 主力净占比(%);没读到是 null */
  main_pct: number | null;
  /** 当日涨跌幅(%);停牌无报价是 null */
  change_pct: number | null;
  /** 现价(元);没读到是 null */
  price: number | null;
  /** 成交额(元);没读到是 null */
  amount: number | null;
  /** 总市值(元);没读到是 null */
  mcap: number | null;
}
export interface StockFlowSnapshot {
  /** 快照取到的时刻(ISO);复用缓存时是**原来那次**取到的时刻。两头榜取更早的那次 —— 数据 freshness 以旧的那头为准 */
  fetched_at: string | null;
  /** fetched_at 的北京时间 HH:MM;解析不了是 null */
  clock: string | null;
  /** 快照已经过了几分钟(取视图运行时刻 − fetched_at);算不出是 null */
  age_minutes: number | null;
  /** 这次两头用的是不是都复用的快照(有一头现取就是 false) */
  cached: boolean;
}
export interface StockFlowResult {
  available: boolean;
  reason: string | null;
  /** 读到主力净额的只数:流入榜 / 流出榜各多少 */
  listed_in: number;
  listed_out: number;
  top_in: StockFlowRow[];
  top_out: StockFlowRow[];
  snapshot: StockFlowSnapshot;
  summary: string; note: string; timeliness: string;
  generated_at: string; gaps: string[]; source: string;
}

// ── 信封读取 ──
interface Evidence { field?: unknown; value?: unknown; record_key?: unknown; note?: unknown }
interface Envelope { status?: unknown; evidence?: unknown; missing?: unknown }
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function evidenceOf(env: Envelope | null): Evidence[] {
  return env && Array.isArray(env.evidence) ? (env.evidence as Evidence[]) : [];
}

/** 数值证据字段 → 行的槽位(字段名照 mapper 契约:main_net / main_pct / change_pct / price / amount / mcap) */
const NUM_FIELDS: Record<string, "main_net" | "main_pct" | "change_pct" | "price" | "amount" | "mcap"> = {
  main_net: "main_net", main_pct: "main_pct", change_pct: "change_pct", price: "price", amount: "amount", mcap: "mcap",
};

interface FlowRow {
  code: string; name: string; industry: string | null;
  main_net: number | null; main_pct: number | null; change_pct: number | null;
  price: number | null; amount: number | null; mcap: number | null;
}
/**
 * 个股资金流榜的证据按股票归行:record_key = 代码,note =「名称(代码);行业=…;净流入榜第 N 名(全市场 M 只)」,
 * 字段 main_net(元)/ main_pct(%) / change_pct(%) / price(元) / amount(元) / mcap(元) / industry(东财 f100,文本)。
 * 行业读证据字段;名称 mapper 不单独给字段,退回 note 第一段(截掉「(代码)」后缀)。
 */
function nameOfNote(note: unknown): string {
  if (typeof note !== "string" || !note) return "";
  const head = note.split(";")[0]!;
  const paren = head.indexOf("(");
  return (paren > 0 ? head.slice(0, paren) : head).trim();
}
function rowsOfFlow(env: Envelope | null): FlowRow[] {
  const byCode = new Map<string, FlowRow>();
  const noteOfCode = new Map<string, string>();
  for (const e of evidenceOf(env)) {
    if (typeof e.field !== "string" || typeof e.record_key !== "string" || !e.record_key) continue;
    const code = e.record_key;
    let row = byCode.get(code);
    if (!row) {
      row = { code, name: "", industry: null, main_net: null, main_pct: null, change_pct: null, price: null, amount: null, mcap: null };
      byCode.set(code, row);
    }
    if (typeof e.note === "string" && e.note && !noteOfCode.has(code)) noteOfCode.set(code, e.note);
    if (e.field === "industry") { if (typeof e.value === "string" && e.value) row.industry = e.value; continue; }
    const slot = NUM_FIELDS[e.field];
    const v = num(e.value);
    if (slot && v !== null) row[slot] = v;
  }
  for (const [code, row] of byCode) if (!row.name) row.name = nameOfNote(noteOfCode.get(code));
  return [...byCode.values()];
}

/** 主力净额降序 = 流入榜;升序 = 流出榜。净额没读到的不进榜(记「缺」不填 0);并列按代码定序 */
function rankSide(rows: FlowRow[], direction: "in" | "out"): { listed: number; top: StockFlowRow[] } {
  const known = rows.filter((r) => r.main_net !== null);
  const byNet = [...known].sort((a, b) => (direction === "in" ? b.main_net! - a.main_net! : a.main_net! - b.main_net!) || a.code.localeCompare(b.code));
  const top = byNet.slice(0, STOCK_FLOW_TOP).map((r, i) => ({
    rank: i + 1, code: r.code, name: r.name, industry: r.industry,
    main_net: r.main_net!, main_pct: r.main_pct, change_pct: r.change_pct, price: r.price, amount: r.amount, mcap: r.mcap,
  }));
  return { listed: known.length, top };
}

const yi = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${(v / 1e8).toFixed(1)} 亿`);

function summarize(listedIn: number, listedOut: number, topIn: StockFlowRow[], topOut: StockFlowRow[], gaps: string[]): string {
  const bits = [`个股资金流榜:流入榜读到主力净额的个股 ${listedIn} 只,流出榜 ${listedOut} 只`];
  if (topIn.length) bits.push(`流入居前:${topIn.slice(0, 3).map((x) => `${x.name || x.code} ${yi(x.main_net)}`).join("、")}`);
  if (topOut.length) bits.push(`流出居前:${topOut.slice(0, 3).map((x) => `${x.name || x.code} ${yi(x.main_net)}`).join("、")}`);
  if (gaps.length) bits.push(`缺口 ${gaps.length} 项(见缺口清单)`);
  return `${bits.join(",")}。`;
}

interface SideResult { rows: FlowRow[]; fetchedAt: string | null; cached: boolean; ok: boolean; via: "primary" | "tx" | null }

/** 取到信封就把行读出来、缺口写清(空榜 / 没取全都逐条记,不填 0);via 记这头的数走的哪个通道 */
function sideOf(env: Envelope, r: { fetched_at?: string; cached: boolean }, via: "primary" | "tx", label: string, gaps: string[]): SideResult {
  const rows = rowsOfFlow(env);
  if (!rows.length) gaps.push(`个股资金流${label}一条个股都没读到`);
  const partial = Array.isArray(env.missing) ? (env.missing as { reason?: unknown }[]).map((m) => (typeof m.reason === "string" ? m.reason : "")).filter(Boolean)[0] : undefined;
  if (partial) gaps.push(`个股资金流${label}没取全:${partial}`);
  return { rows, fetchedAt: timeOf(r), cached: r.cached, ok: true, via };
}

/**
 * 一头榜取数:主通道失败(抛错或信封 failed)→ 腾讯备源(direction / top_n 同传);两头都失败逐条写缺口,不填 0。
 * 另一头照常各取各的(一头失败另一头仍显示);失败那次也记下取数时刻(快照时效行要有东西可算)。
 */
async function fetchSide(ctx: ServiceContext, direction: "in" | "out", consistency: Consistency, signal: AbortSignal, gaps: string[]): Promise<SideResult> {
  const label = direction === "in" ? "流入榜" : "流出榜";
  const args: Record<string, unknown> = { direction, top_n: STOCK_FLOW_TOP_N };
  let fetchedAt: string | null = null;
  let why: string | null = null;
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "em_stock_fund_flow_rank", args, consistency, signal });
    fetchedAt = timeOf(r);
    const env = r.envelope as Envelope;
    if (env.status !== "failed") return sideOf(env, r, "primary", label, gaps);
    why = failedNote(env) || "源没给原因";
  } catch (e) {
    if (signal.aborted) throw e;
    why = noteOf(e);
  }
  gaps.push(`个股资金流${label}没取到(${why})`);
  try {
    const r = await fetchEndpoint(ctx, { endpoint: STOCK_FLOW_BACKUP_ENDPOINT, args, consistency, signal });
    fetchedAt = timeOf(r);
    const env = r.envelope as Envelope;
    if (env.status !== "failed") return sideOf(env, r, "tx", label, gaps);
    why = failedNote(env) || "源没给原因";
  } catch (e) {
    if (signal.aborted) throw e;
    why = noteOf(e);
  }
  gaps.push(`个股资金流${label}腾讯备源也没取到(${why})`);
  return { rows: [], fetchedAt, cached: false, ok: false, via: null };
}

export async function stockFlow(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<StockFlowResult> {
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const refresh = query.refresh === "1";
  const consistency: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: LIVE_MAX_AGE_MS };
  const gaps: string[] = [];

  // ── 流入 / 流出两头榜(各自取数;一头失败另一头仍显示) ──
  const inSide = await fetchSide(ctx, "in", consistency, signal, gaps);
  const outSide = await fetchSide(ctx, "out", consistency, signal, gaps);
  const inRank = rankSide(inSide.rows, "in");
  const outRank = rankSide(outSide.rows, "out");
  if (inSide.ok && inSide.rows.length && !inRank.listed) gaps.push(`个股资金流流入榜有 ${inSide.rows.length} 只,主力净额一条都没读到(不填 0)`);
  if (outSide.ok && outSide.rows.length && !outRank.listed) gaps.push(`个股资金流流出榜有 ${outSide.rows.length} 只,主力净额一条都没读到(不填 0)`);

  // ── 快照时效:测出来的(取数时刻)+ 声明的(源延迟 / 复用上限);两头取更早的那次 ──
  let fetchedAt: string | null = null;
  let oldest = Number.POSITIVE_INFINITY;
  for (const side of [inSide, outSide]) {
    if (!side.fetchedAt) continue;
    const t = Date.parse(side.fetchedAt);
    if (Number.isFinite(t) && t < oldest) { oldest = t; fetchedAt = side.fetchedAt; }
  }
  const cached = inSide.cached && outSide.cached;
  let clock: string | null = null;
  let ageMinutes: number | null = null;
  if (fetchedAt) {
    const t = Date.parse(fetchedAt);
    if (Number.isFinite(t)) {
      clock = localClock(new Date(t), SCHEDULE_TZ).hm;
      ageMinutes = Math.max(0, Math.round((now.getTime() - t) / 60_000));
    }
  }

  const available = inRank.listed > 0 || outRank.listed > 0;
  // 备源成功的那几头才追加标注(一头主一头备照实说是哪头);都没成功时三个声明维持主路径原文
  const txSides = [inSide.via === "tx" ? "流入榜" : null, outSide.via === "tx" ? "流出榜" : null].filter((x): x is string => x !== null);
  const viaTx = txSides.length > 0;
  const which = txSides.join(" / ");
  return {
    available,
    reason: available ? null : gaps.length ? `个股资金流榜没取到或榜是空的(缺口 ${gaps.length} 项)` : "流入流出两头榜都是空的",
    listed_in: inRank.listed,
    listed_out: outRank.listed,
    top_in: inRank.top, top_out: outRank.top,
    snapshot: { fetched_at: fetchedAt, clock, age_minutes: ageMinutes, cached },
    summary: summarize(inRank.listed, outRank.listed, inRank.top, outRank.top, gaps),
    note: viaTx ? `${STOCK_FLOW_NOTE} 本次 ${which} 经腾讯备源(${STOCK_FLOW_BACKUP_ENDPOINT}):${STOCK_FLOW_TX_CALIBER}` : STOCK_FLOW_NOTE,
    timeliness: viaTx ? `${STOCK_FLOW_TIMELINESS} 本次 ${which} 经腾讯备源(${STOCK_FLOW_BACKUP_ENDPOINT}):腾讯行逐条缺行业 → 信封必为 partial → 不落快照、每次调用都现取;「5 分钟内复用」只约束主通道快照。` : STOCK_FLOW_TIMELINESS,
    generated_at: now.toISOString(), gaps,
    source: viaTx ? `${STOCK_FLOW_SOURCE};本次 ${which} 经腾讯备源(${STOCK_FLOW_BACKUP_ENDPOINT}:getBoardRankList netMainIn)` : STOCK_FLOW_SOURCE,
  };
}
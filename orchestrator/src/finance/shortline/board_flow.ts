/**
 * 行业资金流 · 今日榜(盯盘页的资金流一段):东财板块资金流今日榜,流入前十 / 流出前十。
 *
 * 🔴 备源接线(2026-12-11 push2/clist 成片故障):主端点 em_board_fund_flow 失败(抛错或信封 failed)
 *    → 换东财自家 getbkzj 备源(em_board_fund_flow_bkzj,days=1 → 今日,f62 同口径,行形状镜像主端点);
 *    成功时 source / note / timeliness 如实追加「经 getbkzj 备源」与口径差异,缺口照写主通道原因;
 *    两边都失败 → 维持缺口行为(逐条写原因,不填 0)。主通道成功时三个声明字符串一字不变。
 *
 * 🔴 时效接线是这个视图的正事:快照是**测出来**的(fetchEndpoint 回 fetched_at / cached),
 *    换算成北京时间时刻与已过的分钟数写进结果;源自带的分钟级延迟和「15 分钟内复用快照、
 *    refresh=1 强制现取」写进 timeliness 声明。拿旧数据不说是旧的等于骗人(service.ts 的
 *    fetched_at 注释),所以页面必须把快照时刻显示出来。
 *
 * 主力净额是东财口径的大单净流入(元);净占比、板块涨跌同榜给出。主力净额没读到的板块
 * 不进榜(记「缺」,不填 0)。榜是已发生的资金流读数,不是排序推荐。
 *
 * 🔴 这一页是**当下口径**的读数:不认复盘日期(查询里带 date 也忽略),行业固定为 industry。只读,不写盘。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote } from "../schedule.ts";
import { noteOf, timeOf } from "./history.ts";
import { boardNameOf, LIVE_MAX_AGE_MS } from "./sector_heat.ts";

/** 流入 / 流出各列几只 */
export const BOARD_FLOW_TOP = 10;
/** 取全部行业(约 496 个):流出那头才不是「前 20 名里的最后几名」 */
export const BOARD_FLOW_TOP_N = 500;

export const BOARD_FLOW_SOURCE = "东财板块资金流今日榜(em_board_fund_flow:行业 · 主力净额降序 · 页面自带分钟级延迟)";
export const BOARD_FLOW_NOTE =
  "主力净额 = 东财口径的主力净流入(元);净占比 = 主力净额占板块成交额的比例(%);板块涨跌 = 今日涨跌幅(%)。" +
  "流入前十 / 流出前十各按主力净额排;主力净额没读到的板块不进榜(记「缺」,不填 0)。" +
  "榜描述已发生的资金流读数,不是预测、不是推荐。";
export const BOARD_FLOW_TIMELINESS =
  "东财资金流页面本身有分钟级延迟;快照 15 分钟内复用(页面刷新不强制重取),refresh=1 强制现取。" +
  "快照时刻(北京时间)与已过的分钟数写在结果里,读数要和时效一起看。这一页是当下口径,不随复盘日期变。";

// ── 备源:东财 getbkzj(data.eastmoney.com/dataapi/bkzj,主端点 em_board_fund_flow 的备源) ──
//: push2/clist 通道故障期间实测存活;主力净额同口径(f62 = 超大单 + 大单,元)。
//  注册表只声明 days 一个键(board_type / top_n 走端点默认:industry / 500),days=1 → 今日。
const BOARD_FLOW_BACKUP_ENDPOINT = "em_board_fund_flow_bkzj";
const BOARD_FLOW_BACKUP_ARGS: Record<string, unknown> = { days: "1" };

const BOARD_FLOW_BACKUP_SOURCE_MARK = ";本次东财 clist 通道不可用,经 getbkzj 备源(data.eastmoney.com/dataapi/bkzj · f62 同口径)";
const BOARD_FLOW_BACKUP_NOTE =
  "本次经 getbkzj 备源:东财 clist 通道不可用;getbkzj 是东财自家板块资金流数据接口(独立于 push2/clist)," +
  "主力净额与主通道同口径(f62 = 超大单 + 大单,元;2026-12-11 实测与 clist 同日读数一致);" +
  "该接口不给板块涨跌% 与净占比 → 留空,不填 0。";
const BOARD_FLOW_BACKUP_TIMELINESS =
  "本次经 getbkzj 备源:端点缓存 5 分钟(300 秒),快照复用窗口随端点缓存收窄到 5 分钟(视图级 15 分钟上限不再起作用)。";

export interface BoardFlowRow {
  rank: number;
  code: string;
  name: string;
  /** 主力净额(元);进榜的都是读到了的 */
  main_net: number;
  /** 净占比(%);没读到是 null */
  main_pct: number | null;
  /** 板块今日涨跌(%);没读到是 null */
  change_pct: number | null;
}
export interface BoardFlowSnapshot {
  /** 快照取到的时刻(ISO);复用缓存时是**原来那次**取到的时刻 */
  fetched_at: string | null;
  /** fetched_at 的北京时间 HH:MM;解析不了是 null */
  clock: string | null;
  /** 快照已经过了几分钟(取视图运行时刻 − fetched_at);算不出是 null */
  age_minutes: number | null;
  /** 这次用的是不是复用的快照(没重新取数) */
  cached: boolean;
}
export interface BoardFlowResult {
  available: boolean;
  reason: string | null;
  /** 上游板块总数(extra.total);没读到是 null */
  board_count: number | null;
  /** 读到主力净额的板块只数 */
  listed: number;
  top_in: BoardFlowRow[];
  top_out: BoardFlowRow[];
  snapshot: BoardFlowSnapshot;
  summary: string; note: string; timeliness: string;
  generated_at: string; gaps: string[]; source: string;
}

// ── 信封读取 ──
interface Evidence { field?: unknown; value?: unknown; record_key?: unknown; note?: unknown }
interface Envelope { status?: unknown; evidence?: unknown; extra?: unknown; missing?: unknown }
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function evidenceOf(env: Envelope | null): Evidence[] {
  return env && Array.isArray(env.evidence) ? (env.evidence as Evidence[]) : [];
}
function extraOf<T>(env: Envelope | null, key: string): T | null {
  const extra = env?.extra;
  if (!extra || typeof extra !== "object") return null;
  const v = (extra as Record<string, unknown>)[key];
  return v === undefined || v === null ? null : (v as T);
}

interface FlowRow { code: string; name: string; main_net: number | null; main_pct: number | null; change_pct: number | null }
/**
 * 今日榜的证据按板块归行:record_key = industry|板块代码,note =「板块名 排名 N」,
 * 字段 board_main_net_today(元)/ board_main_pct_today(%) / board_change_pct_today(%)。
 */
function rowsOfFlow(env: Envelope | null): FlowRow[] {
  const byCode = new Map<string, FlowRow>();
  for (const e of evidenceOf(env)) {
    if (typeof e.field !== "string" || typeof e.record_key !== "string" || !e.record_key.startsWith("industry|")) continue;
    if (!["board_main_net_today", "board_main_pct_today", "board_change_pct_today"].includes(e.field)) continue;
    const code = e.record_key.slice("industry|".length);
    if (!code) continue;
    let row = byCode.get(code);
    if (!row) { row = { code, name: boardNameOf(e.note), main_net: null, main_pct: null, change_pct: null }; byCode.set(code, row); }
    const v = num(e.value);
    if (v === null) continue;
    if (e.field === "board_main_net_today") row.main_net = v;
    else if (e.field === "board_main_pct_today") row.main_pct = v;
    else row.change_pct = v;
  }
  return [...byCode.values()];
}

/** 主力净额降序 = 流入榜;升序 = 流出榜。净额没读到的不进榜(记「缺」不填 0);并列按代码定序 */
function rankOf(rows: FlowRow[]): { listed: number; top_in: BoardFlowRow[]; top_out: BoardFlowRow[] } {
  const known = rows.filter((r) => r.main_net !== null);
  const byNet = [...known].sort((a, b) => b.main_net! - a.main_net! || a.code.localeCompare(b.code));
  const withRank = (list: FlowRow[]): BoardFlowRow[] =>
    list.map((r, i) => ({ rank: i + 1, code: r.code, name: r.name, main_net: r.main_net!, main_pct: r.main_pct, change_pct: r.change_pct }));
  return { listed: known.length, top_in: withRank(byNet.slice(0, BOARD_FLOW_TOP)), top_out: withRank([...byNet].reverse().slice(0, BOARD_FLOW_TOP)) };
}

const yi = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${(v / 1e8).toFixed(1)} 亿`);

function summarize(listed: number, board_count: number | null, top_in: BoardFlowRow[], top_out: BoardFlowRow[], gaps: string[]): string {
  const bits = [`行业资金流今日榜:读到主力净额的板块 ${listed} 个${board_count !== null ? `(上游共 ${board_count} 个)` : ""}`];
  if (top_in.length) bits.push(`流入居前:${top_in.slice(0, 3).map((x) => `${x.name || x.code} ${yi(x.main_net)}`).join("、")}`);
  if (top_out.length) bits.push(`流出居前:${top_out.slice(0, 3).map((x) => `${x.name || x.code} ${yi(x.main_net)}`).join("、")}`);
  if (gaps.length) bits.push(`缺口 ${gaps.length} 项(见缺口清单)`);
  return `${bits.join(",")}。`;
}

type BoardFetchVia = "primary" | "backup";
interface BoardFetch { env: Envelope | null; fetchedAt: string | null; cached: boolean; via: BoardFetchVia | null }

/**
 * 今日榜取数:主通道(em_board_fund_flow)失败(抛错或信封 status=failed)→ getbkzj 备源。
 * 备源只在主通道**失败**时打(主通道 ok 但榜空 / 净额全缺是既有缺口行为,不换源);
 * 两边都失败 → 缺口逐条写原因(不填 0);失败那次也记下取数时刻(快照时效行要有东西可算)。
 */
async function fetchTodayEnv(ctx: ServiceContext, consistency: Consistency, signal: AbortSignal, gaps: string[]): Promise<BoardFetch> {
  let fetchedAt: string | null = null;
  let why: string | null = null;
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "em_board_fund_flow", args: { board_type: "industry", period: "today", top_n: BOARD_FLOW_TOP_N }, consistency, signal });
    fetchedAt = timeOf(r);
    const env = r.envelope as Envelope;
    if (env.status !== "failed") return { env, fetchedAt, cached: r.cached, via: "primary" };
    why = failedNote(env) || "源没给原因";
  } catch (e) {
    if (signal.aborted) throw e;
    why = noteOf(e);
  }
  gaps.push(`行业资金流今日榜没取到(${why})`);
  try {
    const r = await fetchEndpoint(ctx, { endpoint: BOARD_FLOW_BACKUP_ENDPOINT, args: BOARD_FLOW_BACKUP_ARGS, consistency, signal });
    fetchedAt = timeOf(r);
    const env = r.envelope as Envelope;
    if (env.status !== "failed") return { env, fetchedAt, cached: r.cached, via: "backup" };
    why = failedNote(env) || "源没给原因";
  } catch (e) {
    if (signal.aborted) throw e;
    why = noteOf(e);
  }
  gaps.push(`行业资金流今日榜 getbkzj 备源也没取到(${why})`);
  return { env: null, fetchedAt, cached: false, via: null };
}

export async function boardFlow(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<BoardFlowResult> {
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const refresh = query.refresh === "1";
  const consistency: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: LIVE_MAX_AGE_MS };
  const gaps: string[] = [];

  // ── 今日榜(全行业;主通道失败 → getbkzj 备源;失败 / 没取到逐条写缺口,不填 0) ──
  const got = await fetchTodayEnv(ctx, consistency, signal, gaps);
  const env = got.env;
  const okEnv = env !== null && env.status !== "failed";

  const rows = okEnv ? rowsOfFlow(env) : [];
  if (okEnv && !rows.length) gaps.push("今日榜一条板块都没读到");
  const partial = okEnv ? (Array.isArray(env?.missing) ? (env!.missing as { reason?: unknown }[]).map((m) => (typeof m.reason === "string" ? m.reason : "")).filter(Boolean)[0] : undefined) : undefined;
  if (partial) gaps.push(`资金流今日榜没取全:${partial}`);

  const st = rankOf(rows);
  if (okEnv && rows.length && !st.listed) gaps.push(`今日榜有 ${rows.length} 个板块,主力净额一条都没读到(不填 0)`);

  // ── 快照时效:测出来的(取数时刻) + 声明的(源延迟 / 复用上限) ──
  let clock: string | null = null;
  let ageMinutes: number | null = null;
  if (got.fetchedAt) {
    const t = Date.parse(got.fetchedAt);
    if (Number.isFinite(t)) {
      clock = localClock(new Date(t), SCHEDULE_TZ).hm;
      ageMinutes = Math.max(0, Math.round((now.getTime() - t) / 60_000));
    }
  }

  // 备源成功才追加标注;两边都没成功时三个声明维持主路径原文(不拿备源冒充,也不提前标注)
  const viaBackup = got.via === "backup";
  const available = st.listed > 0;
  return {
    available,
    reason: available ? null : gaps.length ? `资金流榜没取到或榜是空的(缺口 ${gaps.length} 项)` : "今日榜是空的",
    board_count: okEnv ? extraOf<number>(env, "total") : null,
    listed: st.listed,
    top_in: st.top_in, top_out: st.top_out,
    snapshot: { fetched_at: got.fetchedAt, clock, age_minutes: ageMinutes, cached: got.cached },
    summary: summarize(st.listed, okEnv ? extraOf<number>(env, "total") : null, st.top_in, st.top_out, gaps),
    note: viaBackup ? `${BOARD_FLOW_NOTE} ${BOARD_FLOW_BACKUP_NOTE}` : BOARD_FLOW_NOTE,
    timeliness: viaBackup ? `${BOARD_FLOW_TIMELINESS} ${BOARD_FLOW_BACKUP_TIMELINESS}` : BOARD_FLOW_TIMELINESS,
    generated_at: now.toISOString(), gaps,
    source: viaBackup ? `${BOARD_FLOW_SOURCE}${BOARD_FLOW_BACKUP_SOURCE_MARK}` : BOARD_FLOW_SOURCE,
  };
}
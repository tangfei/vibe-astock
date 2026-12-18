/**
 * 板块热度:一天里钱和情绪集中在哪些行业 —— 四个已有读数的组合排名,不新增取数层。
 *   ① cn_shortline_facts 题材结构:涨停 / 炸板池按东财行业分组,每行业的涨停只数、最高板、炸板只数、炸板率、首封时间;
 *   ② em_industry_comparison:行业板块实时快照,每行业的涨跌 %、涨 / 跌家数;
 *   ③ em_board_fund_flow(行业 · 今日):行业板块资金流今日榜,主力净额(盘中带分钟级延迟,时效在结果里声明);主通道失败切 getbkzj 备源;
 *   ④ cn_shortline_theme_rotation:近 N 个交易日主线题材(涨停原因标签,和行业是两套分组,单列一块)。
 * 热度 = 四个维度(涨停只数 / 行业涨跌 / 主力净流入 / 封板质量 = 1 − 炸板率)的名次加权分,
 * 权重是具名常量 HEAT_WEIGHTS;某行业缺某个维度就按其余维度的权重归一,逐行标注 —— 缺的填「缺」,不填 0。
 * 行业对比与资金流今日榜是实时榜、只有当天口径:看历史日期时不取(缺口里写明),热度只按涨停结构维度算。
 * 榜的单位 = 有涨停的行业 ∪ 行业涨跌前 10 ∪ 主力净流入前 10(三份并集去重)。
 * 热度描述的是已发生的读数,不构成预测或推荐。只读,不写盘。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote } from "../schedule.ts";
import { consistencyFor, noteOf, retentionFloor, roundTo, validDate } from "./history.ts";

export const HEAT_DIMS = ["limit_up", "board_change", "main_net", "seal"] as const;
export type HeatDim = (typeof HEAT_DIMS)[number];
/** 热度权重(和为 1):涨停只数最重,封板质量最轻 —— 改权重 = 改口径,页面口径说明跟着这里走 */
export const HEAT_WEIGHTS: Record<HeatDim, number> = { limit_up: 0.3, board_change: 0.25, main_net: 0.25, seal: 0.2 };
export const DIM_LABELS: Record<HeatDim, string> = { limit_up: "涨停只数", board_change: "行业涨跌", main_net: "主力净流入", seal: "封板质量" };
/** 实时榜的快照缓存上限:15 分钟内复用页面刷新不强制重取;refresh=1 一律现取 */
export const LIVE_MAX_AGE_MS = 15 * 60_000;
/** 题材轮动窗口(交易日)与列出条数 */
export const ROTATION_DAYS = 5;
export const ROTATION_TOP = 8;
/** 实时榜并进热度榜的条数(行业涨跌前 N + 主力净流入前 N) */
export const LIVE_TOP = 10;

export const SECTOR_HEAT_SOURCE = "东财涨停 / 炸板池(cn_shortline_facts 题材结构)+ 行业板块实时对比(em_industry_comparison)+ 行业板块资金流今日榜(em_board_fund_flow)+ 题材轮动(cn_shortline_theme_rotation)";
export const SECTOR_HEAT_NOTE =
  "热度 = 涨停只数(0.30)、行业涨跌(0.25)、主力净流入(0.25)、封板质量 = 1 − 炸板率(0.20)四个维度的名次加权分,乘 100,越高越热。" +
  "名次分 = (人数 − 名次) ÷ (人数 − 1),并列同名次;某行业缺某个维度就按其余维度的权重归一(逐行标注),不填 0。" +
  "榜的单位 = 有涨停的行业 ∪ 行业涨跌前 10 ∪ 主力净流入前 10(并集去重)。题材轮动按涨停原因标签分组,和行业是两套口径,单独列。" +
  "热度描述已发生的读数,不是预测、不是推荐。";
export const SECTOR_HEAT_TIMELINESS =
  "行业对比与资金流今日榜是实时快照:东财资金流页面本身有分钟级延迟;15 分钟内复用快照缓存,页面刷新强制重取。" +
  "涨停结构与题材轮动按日读取、收盘后缓存;历史日期没有实时榜,只按涨停结构维度算。";

// ── 备源:东财 getbkzj(data.eastmoney.com/dataapi/bkzj,em_board_fund_flow 的备源)──
//: 与 board_flow.ts 的备源是同一对端点与参数(那边是资金流页,这里是板块热度页;标注文案各写各的)。
//: push2/clist 通道故障期间实测存活;主力净额同口径(f62 = 超大单 + 大单,元)。
//: 注册表只声明 days 一个键(board_type / top_n 走端点默认),days=1 → 今日。该接口不给板块涨跌% 与净占比 → 留空,不填 0。
const FUND_BACKUP_ENDPOINT = "em_board_fund_flow_bkzj";
const FUND_BACKUP_ARGS: Record<string, unknown> = { days: "1" };
const FUND_BACKUP_SOURCE_MARK = ";本次东财 clist 通道不可用,板块资金流经 getbkzj 备源(data.eastmoney.com/dataapi/bkzj · f62 同口径)";
const FUND_BACKUP_NOTE =
  "本次板块资金流经 getbkzj 备源:东财 clist 通道不可用;getbkzj 是东财自家板块资金流数据接口(独立于 push2/clist)," +
  "主力净额与主通道同口径(f62 = 超大单 + 大单,元);该接口不给板块净占比 → 留空,不填 0。";
const FUND_BACKUP_TIMELINESS = "本次板块资金流经 getbkzj 备源:端点缓存 5 分钟(300 秒),快照复用窗口随端点缓存收窄到 5 分钟(视图级 15 分钟上限不再起作用)。";

export interface SectorHeatRow {
  sector: string;
  /** 涨停结构(cn_shortline_facts,按东财行业) */
  limit_up: number | null; highest: number | null; broken: number | null; broken_rate: number | null; first_seal: string | null;
  /** 行业板块实时对比(em_industry_comparison) */
  board_code: string | null; change_pct: number | null; up_count: number | null; down_count: number | null;
  /** 资金流今日榜(em_board_fund_flow,单位元) */
  main_net: number | null; main_pct: number | null;
  /** 组合热度(0~100);一个维度都没有时是 null */
  heat: number | null; used: HeatDim[]; missing: HeatDim[]; row_note: string;
}
export interface RotationTopic { tag: string; status: string; active_days: number | null; top3_days: number | null; latest: number | null }
export interface SectorHeatResult {
  date: string;
  available: boolean;
  reason: string | null;
  theme_count: number | null;
  concentration: number | null;
  rows: SectorHeatRow[];
  rotation: { available: boolean; reason: string | null; dates: string[]; latest_date: string | null; topics: RotationTopic[] };
  weights: Record<HeatDim, number>;
  summary: string;
  note: string;
  timeliness: string;
  generated_at: string;
  gaps: string[];
  source: string;
}

// ── 信封读取(export:quant/ 视图层共用同一份读法,不写第二份)──
export interface Evidence { field?: unknown; value?: unknown; record_key?: unknown; note?: unknown }
export interface Envelope { status?: unknown; evidence?: unknown; extra?: unknown; missing?: unknown }

export function evidenceOf(env: Envelope | null): Evidence[] {
  return env && Array.isArray(env.evidence) ? (env.evidence as Evidence[]) : [];
}
export function extraOf<T>(env: Envelope | null, key: string): T | null {
  const extra = env?.extra;
  if (!extra || typeof extra !== "object") return null;
  const v = (extra as Record<string, unknown>)[key];
  return v === undefined || v === null ? null : (v as T);
}
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export function numAt(evs: Evidence[], field: string, key?: string): number | null {
  for (const e of evs) {
    if (e.field !== field) continue;
    if (key === undefined ? e.record_key != null : e.record_key !== key) continue;
    const v = num(e.value);
    if (v !== null) return v;
  }
  return null;
}
export function textAt(evs: Evidence[], field: string, key?: string): string | null {
  for (const e of evs) {
    if (e.field !== field) continue;
    if (key === undefined ? e.record_key != null : e.record_key !== key) continue;
    if (typeof e.value === "string" && e.value) return e.value;
  }
  return null;
}
/** 证据 note「板块名 排名 3 领涨 xx」/「板块名 排名 3」→ 板块名(取不到返回空串,调用方当缺数处理) */
export function boardNameOf(note: unknown): string {
  if (typeof note !== "string") return "";
  const i = note.indexOf(" 排名 ");
  return (i > 0 ? note.slice(0, i) : note).trim();
}

interface FactTheme { limit_up: number | null; highest: number | null; broken: number | null; broken_rate: number | null; first_seal: string | null }
/** cn_shortline_facts 的题材结构块:每行业一组涨停读数 */
function themesOfFacts(env: Envelope | null): { themes: Map<string, FactTheme>; count: number | null; concentration: number | null } {
  const evs = evidenceOf(env);
  const themes = new Map<string, FactTheme>();
  for (const e of evs) {
    if (typeof e.field === "string" && e.field.startsWith("theme_") && typeof e.record_key === "string" && e.record_key && !themes.has(e.record_key)) {
      themes.set(e.record_key, { limit_up: null, highest: null, broken: null, broken_rate: null, first_seal: null });
    }
  }
  for (const [k, t] of themes) {
    t.limit_up = numAt(evs, "theme_limit_up", k);
    t.highest = numAt(evs, "theme_highest", k);
    t.broken = numAt(evs, "theme_broken", k);
    t.broken_rate = numAt(evs, "theme_broken_rate", k);
    t.first_seal = textAt(evs, "theme_first_seal", k);
  }
  return { themes, count: numAt(evs, "theme_count"), concentration: numAt(evs, "theme_concentration") };
}

interface BoardStat { code: string; change_pct: number | null; up_count: number | null; down_count: number | null }
/** em_industry_comparison:每行业涨跌与涨跌家数(record_key = 板块代码,note 带板块名) */
function boardsOfComparison(env: Envelope | null): Map<string, BoardStat> {
  const evs = evidenceOf(env);
  const boards = new Map<string, BoardStat>();
  for (const e of evs) {
    if (typeof e.field !== "string" || !e.field.startsWith("industry_board_") || e.field === "industry_board_total") continue;
    if (typeof e.record_key !== "string" || !e.record_key) continue;
    const name = boardNameOf(e.note);
    if (name && !boards.has(name)) boards.set(name, { code: e.record_key, change_pct: null, up_count: null, down_count: null });
  }
  for (const [, b] of boards) {
    b.change_pct = numAt(evs, "industry_board_change_pct", b.code);
    b.up_count = numAt(evs, "industry_board_up_count", b.code);
    b.down_count = numAt(evs, "industry_board_down_count", b.code);
  }
  return boards;
}

interface FundStat { main_net: number | null; main_pct: number | null }
/** em_board_fund_flow(行业 · 今日):主力净额与占比(record_key = industry|板块代码,note 带板块名) */
function flowsOfFund(env: Envelope | null): { flows: Map<string, FundStat>; partial: string | null } {
  const evs = evidenceOf(env);
  const flows = new Map<string, FundStat>();
  for (const e of evs) {
    if (typeof e.field !== "string" || !e.field.startsWith("board_main_") || typeof e.record_key !== "string" || !e.record_key.startsWith("industry|")) continue;
    const name = boardNameOf(e.note);
    if (name && !flows.has(name)) flows.set(name, { main_net: null, main_pct: null });
  }
  const byKey = new Map<string, string>();
  for (const e of evs) if (typeof e.record_key === "string" && e.record_key.startsWith("industry|")) {
    const name = boardNameOf(e.note);
    if (name) byKey.set(e.record_key, name);
  }
  for (const [key, name] of byKey) {
    const f = flows.get(name);
    if (!f) continue;
    f.main_net = numAt(evs, "board_main_net_today", key);
    f.main_pct = numAt(evs, "board_main_pct_today", key);
  }
  const missing = Array.isArray(env?.missing) ? (env.missing as { reason?: unknown }[]) : [];
  const partial = missing.map((m) => (typeof m.reason === "string" ? m.reason : "")).filter(Boolean)[0] ?? null;
  return { flows, partial };
}

/** cn_shortline_theme_rotation 的结果结构在 extra.result(计算型端点的信封约定):
 *  result = { date, days, settled, rotation },题材轮动本体在 result.rotation(可用时 {available, dates, themes},不可用时 {available: false, reason})。
 *  🔴 别再按平铺形状读 result.themes —— 真实信封多一层 rotation,平铺读法会把成功的数据报成「没返回结果结构」。 */
function topicsOfRotation(env: Envelope | null): { topics: RotationTopic[]; dates: string[]; available: boolean; reason: string | null } {
  const res = extraOf<{ rotation?: unknown }>(env, "result");
  const rot = res && typeof res === "object" ? res.rotation : null;
  const fallback = `近 ${ROTATION_DAYS} 个交易日没有取到题材轮动(涨停原因源没配或没取到)`;
  if (!rot || typeof rot !== "object") return { topics: [], dates: [], available: false, reason: "题材轮动没返回结果结构" };
  const r = rot as { dates?: unknown; themes?: unknown; available?: unknown; reason?: unknown };
  // 不可用形状 {available: false, reason} 没有 themes 键 —— 先看 available,再看结构,别把源的话吞成结构缺口
  if (r.available === false) {
    return { topics: [], dates: [], available: false, reason: typeof r.reason === "string" && r.reason ? r.reason : fallback };
  }
  if (!Array.isArray(r.themes)) return { topics: [], dates: [], available: false, reason: "题材轮动没返回结果结构" };
  const dates = Array.isArray(r.dates) ? r.dates.filter((d): d is string => typeof d === "string") : [];
  const topics: RotationTopic[] = [];
  for (const t of r.themes) {
    const raw = (t ?? {}) as { tag?: unknown; status?: unknown; active_days?: unknown; top3_days?: unknown; series?: unknown };
    if (typeof raw.tag !== "string" || !raw.tag) continue;
    const series = Array.isArray(raw.series) ? raw.series : [];
    const last = series.length ? num(series[series.length - 1]) : null;
    topics.push({ tag: raw.tag, status: typeof raw.status === "string" ? raw.status : "", active_days: num(raw.active_days), top3_days: num(raw.top3_days), latest: last });
  }
  topics.sort((a, b) => (b.active_days ?? -1) - (a.active_days ?? -1) || (b.top3_days ?? -1) - (a.top3_days ?? -1) || (b.latest ?? -1) - (a.latest ?? -1) || a.tag.localeCompare(b.tag));
  return { topics: topics.slice(0, ROTATION_TOP), dates, available: topics.length > 0, reason: topics.length ? null : fallback };
}

// ── 热度计算(纯函数) ──
/** 名次分:值越大名次号越小(并列同名次,1224 式);分 = (n − 名次) ÷ (n − 1);只有一条有值给 0.5;缺的保持缺 */
export function rankScores(values: (number | null)[]): (number | null)[] {
  const present = values.filter((v): v is number => v !== null);
  return values.map((v) => {
    if (v === null) return null;
    if (present.length <= 1) return 0.5;
    const rank = 1 + present.filter((x) => x > v).length;
    return roundTo((present.length - rank) / (present.length - 1), 4);
  });
}
/** 四个维度的名次分 → 加权热度(0~100);缺的维度不计入权重和,全缺热度是 null */
export function heatFrom(scores: Partial<Record<HeatDim, number | null>>): { heat: number | null; used: HeatDim[]; missing: HeatDim[] } {
  const used: HeatDim[] = [], missing: HeatDim[] = [];
  let acc = 0, wsum = 0;
  for (const d of HEAT_DIMS) {
    const s = scores[d];
    if (typeof s === "number" && Number.isFinite(s)) { used.push(d); acc += HEAT_WEIGHTS[d] * s; wsum += HEAT_WEIGHTS[d]; }
    else missing.push(d);
  }
  return { heat: wsum > 0 ? roundTo((acc / wsum) * 100, 1) : null, used, missing };
}

interface SectorAcc { sector: string; fact: FactTheme | null; board: BoardStat | null; fund: FundStat | null }

/** 榜的单位:有涨停的行业 ∪ 行业涨跌前 LIVE_TOP ∪ 主力净流入前 LIVE_TOP */
function universeOf(facts: ReturnType<typeof themesOfFacts>, boards: Map<string, BoardStat>, flows: Map<string, FundStat>, live: boolean): SectorAcc[] {
  const top = <T>(entries: [string, T][], val: (t: T) => number | null): string[] =>
    entries.filter(([, v]) => val(v) !== null)
      .sort((a, b) => (val(b[1]) ?? 0) - (val(a[1]) ?? 0) || a[0].localeCompare(b[0]))
      .slice(0, LIVE_TOP).map(([n]) => n);
  const names = new Set<string>(facts.themes.keys());
  if (live) {
    for (const n of top([...boards.entries()], (b) => b.change_pct)) names.add(n);
    for (const n of top([...flows.entries()], (f) => f.main_net)) names.add(n);
  }
  return [...names].map((sector) => ({ sector, fact: facts.themes.get(sector) ?? null, board: boards.get(sector) ?? null, fund: flows.get(sector) ?? null }));
}

function rowsOf(accs: SectorAcc[]): SectorHeatRow[] {
  const [limitS, changeS, netS, sealS] = [
    rankScores(accs.map((a) => a.fact?.limit_up ?? null)),
    rankScores(accs.map((a) => a.board?.change_pct ?? null)),
    rankScores(accs.map((a) => a.fund?.main_net ?? null)),
    // 封板质量只对「有涨停且给了炸板率」的行业有意义;没涨停的行业这一维是缺,不是 0
    rankScores(accs.map((a) => (a.fact && a.fact.limit_up !== null && a.fact.limit_up > 0 && a.fact.broken_rate !== null ? roundTo(1 - a.fact.broken_rate, 4) : null))),
  ];
  const rows = accs.map((a, i): SectorHeatRow => {
    const { heat, used, missing } = heatFrom({ limit_up: limitS[i], board_change: changeS[i], main_net: netS[i], seal: sealS[i] });
    const rowNote = heat === null ? "四个维度都没有值,热度没算" : missing.length ? `缺 ${missing.map((d) => DIM_LABELS[d]).join("、")}(按其余维度归一)` : "";
    return {
      sector: a.sector,
      limit_up: a.fact?.limit_up ?? null, highest: a.fact?.highest ?? null, broken: a.fact?.broken ?? null,
      broken_rate: a.fact?.broken_rate ?? null, first_seal: a.fact?.first_seal ?? null,
      board_code: a.board?.code ?? null, change_pct: a.board?.change_pct ?? null, up_count: a.board?.up_count ?? null, down_count: a.board?.down_count ?? null,
      main_net: a.fund?.main_net ?? null, main_pct: a.fund?.main_pct ?? null,
      heat, used, missing, row_note: rowNote,
    };
  });
  rows.sort((x, y) => (y.heat ?? -1) - (x.heat ?? -1) || (y.limit_up ?? -1) - (x.limit_up ?? -1) || x.sector.localeCompare(y.sector));
  return rows;
}

function summarize(date: string, rows: SectorHeatRow[], facts: { count: number | null; concentration: number | null }, rot: ReturnType<typeof topicsOfRotation>, gaps: string[]): string {
  const bits = [`${date}:热度榜 ${rows.length} 个行业。`];
  if (facts.count !== null) bits.push(`涨停方向 ${facts.count} 个行业${facts.concentration !== null ? `,第一方向占全部涨停的 ${Math.round(facts.concentration * 100)}%` : ""}。`);
  const ranked = rows.filter((r) => r.heat !== null);
  if (ranked.length) bits.push(`热度前三:${ranked.slice(0, 3).map((r) => `${r.sector} ${r.heat}`).join("、")}。`);
  if (rot.available && rot.topics.length) bits.push(`近 ${ROTATION_DAYS} 个交易日主线题材:${rot.topics.slice(0, 3).map((t) => `${t.tag}(连续 ${t.active_days ?? "—"} 天)`).join("、")}。`);
  if (gaps.length) bits.push(`缺口 ${gaps.length} 项(见缺口清单)。`);
  return bits.join("");
}

export async function sectorHeat(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<SectorHeatResult> {
  const date = query.date ?? "";
  if (!validDate(date)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const today = localClock(now, SCHEDULE_TZ).day;
  if (date > today) throw new ServiceError("bad_query", `${date} 还没到`);
  const refresh = query.refresh === "1";
  const live = date === today; // 行业对比与资金流今日榜只有当天口径
  const oldest = retentionFloor(now);
  const gaps: string[] = [];

  interface Got { env: Envelope | null; note: string; via?: "primary" | "backup" | null }
  const grab = async (endpoint: string, args: Record<string, unknown>, consistency: Consistency): Promise<Got> => {
    try {
      const r = await fetchEndpoint(ctx, { endpoint, args, consistency, signal });
      return { env: r.envelope as Envelope, note: "" };
    } catch (e) {
      if (signal.aborted) throw e;
      return { env: null, note: noteOf(e) };
    }
  };
  const dayCons: Consistency = refresh ? { mode: "fresh" } : consistencyFor(date, oldest, false);
  const liveCons: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: LIVE_MAX_AGE_MS };
  const skipped: Got = { env: null, note: "", via: null };

  /** 失败原因(没抛异常但信封 failed / 没取到);成功或 partial 返回 null —— partial 不算失败,不换源 */
  const failWhy = (g: Got): string | null => {
    if (g.env === null) return g.note || "源没回话";
    if (g.env.status === "failed") return failedNote(g.env) || "源没给原因";
    return null;
  };
  /** 资金流今日榜:主通道 em_board_fund_flow → 失败才切 getbkzj 备源(与 board_flow.ts 同一纪律:
   *  ok-but-empty / partial 不切源;两条通道各自的失败各写一条缺口,不合并原因) */
  const grabFund = async (consistency: Consistency): Promise<Got> => {
    const primary = await grab("em_board_fund_flow", { board_type: "industry", period: "today", top_n: 50 }, consistency);
    const why = failWhy(primary);
    if (why === null) return { ...primary, via: "primary" };
    gaps.push(`板块资金流今日榜没取到(${why})`);
    const backup = await grab(FUND_BACKUP_ENDPOINT, FUND_BACKUP_ARGS, consistency);
    const whyB = failWhy(backup);
    if (whyB === null) return { env: backup.env, note: "", via: "backup" };
    gaps.push(`板块资金流今日榜 getbkzj 备源也没取到(${whyB})`);
    return { env: null, note: "", via: null };
  };

  const [factsR, rotR, compR, fundR] = await Promise.all([
    grab("cn_shortline_facts", { date }, dayCons),
    grab("cn_shortline_theme_rotation", { date, days: ROTATION_DAYS }, dayCons),
    live ? grab("em_industry_comparison", {}, liveCons) : Promise.resolve(skipped),
    live ? grabFund(liveCons) : Promise.resolve(skipped),
  ]);
  if (!live) gaps.push("行业对比与板块资金流是实时榜,只有当天口径;这个日期不取,热度只按涨停结构维度算");

  /** 失败 / 没取到 → 缺口一行(写明原因,不填 0);资金流今日榜的缺口由 grabFund 自己写(主 → 备两条) */
  const noteFor = (what: string, r: Got): void => {
    if (r.note) gaps.push(`${what}没取到(${r.note})`);
    else if (!r.env) gaps.push(`${what}没取到`);
    else if (r.env.status === "failed") gaps.push(`${what}没取到(${failedNote(r.env) || "源没给原因"})`);
  };
  const ok = (r: Got) => r.env !== null && r.env.status !== "failed";

  if (!ok(factsR)) { noteFor("涨停结构(板块维度)", factsR); }
  if (!ok(rotR)) noteFor("题材轮动", rotR);
  if (live && !ok(compR)) noteFor("行业板块对比", compR);

  const facts = themesOfFacts(factsR.env);
  if (ok(factsR) && facts.themes.size === 0) gaps.push(`${date} 的涨停池没算出行业结构(非交易日,或池子为空)`);
  const boards = ok(compR) ? boardsOfComparison(compR.env) : new Map<string, BoardStat>();
  const fund = ok(fundR) ? flowsOfFund(fundR.env) : { flows: new Map<string, FundStat>(), partial: null };
  if (live && ok(fundR) && fund.partial) gaps.push(`资金流今日榜没取全:${fund.partial}`);
  if (live && ok(compR) && boards.size === 0) gaps.push("行业板块对比没返回板块");
  const rot = ok(rotR) ? topicsOfRotation(rotR.env) : { topics: [], dates: [], available: false, reason: "题材轮动没取到" };
  if (ok(rotR) && !rot.available) gaps.push(`题材轮动没算出来(${rot.reason})`);

  const rows = rowsOf(universeOf(facts, boards, fund.flows, live));
  // 备源成功才追加标注;两边都没成功时三个声明维持主路径原文(不拿备源冒充,也不提前标注)
  const viaBackup = fundR.via === "backup";
  return {
    date,
    available: rows.length > 0,
    reason: rows.length ? null : gaps.length ? `涨停结构与行业榜都没取到(缺口 ${gaps.length} 项)` : `${date} 没有涨停行业、行业榜也是空的`,
    theme_count: facts.count, concentration: facts.concentration,
    rows,
    rotation: { available: rot.available, reason: rot.available ? null : rot.reason, dates: rot.dates, latest_date: rot.dates.length ? rot.dates[rot.dates.length - 1]! : null, topics: rot.topics },
    weights: HEAT_WEIGHTS,
    summary: summarize(date, rows, facts, rot, gaps),
    note: viaBackup ? `${SECTOR_HEAT_NOTE} ${FUND_BACKUP_NOTE}` : SECTOR_HEAT_NOTE,
    timeliness: viaBackup ? `${SECTOR_HEAT_TIMELINESS} ${FUND_BACKUP_TIMELINESS}` : SECTOR_HEAT_TIMELINESS,
    generated_at: now.toISOString(), gaps,
    source: viaBackup ? `${SECTOR_HEAT_SOURCE}${FUND_BACKUP_SOURCE_MARK}` : SECTOR_HEAT_SOURCE,
  };
}
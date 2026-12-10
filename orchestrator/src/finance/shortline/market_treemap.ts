/**
 * 市场云图(盯盘「市场云图」tab):全市场沪深京 A 股按东财行业分组,面积 = 总市值 / 成交额,颜色 = 当日涨跌幅。
 *
 * 🔴 首趟慢:全市场一趟约 60 页 clist,东财跨进程串行锁下约 1-2 分钟 —— 前端给 slow 提示;
 *    视图 prefer_cache 60 秒挡多 tab / 15 秒轮询穿透到 60 页重取,端点自身缓存 30 分钟兜底,refresh=1 强制现取。
 *
 * 行业 = 东财 f100(申万式二 / 三级,带「Ⅱ」);组名对板块代码(fs=m:90+t:2 的 496 个板块清单按名匹配),
 * 没对上就是 null,不编一个。停牌 / 无报价 → pct = null,灰显 + 单独计数(记 suspended),不填 0,不进涨 / 跌 / 平。
 * 云图是市场结构读数(谁大谁小、什么颜色),不是预测、不是推荐。
 *
 * 🔴 这一页是**当下口径**的读数:不认复盘日期(查询里带 date 也忽略)。只读,不写盘。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote } from "../schedule.ts";
import { noteOf } from "./history.ts";

/** 云图的面积口径:总市值(f20)或成交额(f6);单位都是元 */
export type TreemapMetric = "total_mv" | "amount";
/** 视图级缓存上限:60 秒,挡多 tab / 15 秒轮询穿透到 60 页重取;端点自身缓存 30 分钟兜底 */
const TREEMAP_MAX_AGE_MS = 60_000;
/** 取数进程超时:全市场一趟约 60 页,还要排在东财跨进程串行锁里其他取数后面;fetchEndpoint 默认 180 秒偏紧,提到 5 分钟(其上限 600 秒) */
const TREEMAP_FETCH_TIMEOUT_MS = 300_000;

export const MARKET_TREEMAP_SOURCE = "东财全市场行业云图(em_stock_industry_map:沪深京 A 股 · 东财 f100 行业分组 · 板块代码对名)";
export const MARKET_TREEMAP_NOTE =
  "行业 = 东财 f100(申万式二 / 三级);面积 = 总市值或成交额(元,随 metric 切换);颜色 = 当日涨跌幅(%)。" +
  "停牌 / 无报价灰显、单独计数,不填 0。云图是市场结构读数,不是推荐。";
export const MARKET_TREEMAP_TIMELINESS =
  "端点缓存 30 分钟,视图 60 秒内复用(prefer_cache,挡多 tab 与 15 秒轮询穿透),refresh=1 强制现取。" +
  "全市场一趟约 60 页,东财跨进程串行锁下首趟约 1-2 分钟。" +
  "快照时刻(北京时间)与已过的分钟数写在结果里,读数要和时效一起看。这一页是当下口径,不随复盘日期变。";

export interface TreemapStock {
  code: string;
  name: string;
  /** 当日涨跌幅(%);停牌 / 无报价是 null —— 灰显 + 单独计数,不当 0 */
  pct: number | null;
  /** 面积(元):按 metric 取总市值或成交额;没读到是 null */
  area: number | null;
  /** 停牌 / 没有报价(pct = null) */
  suspended: boolean;
}
export interface TreemapGroup {
  /** 东财行业名(f100);端点按名字给,视图不重排不改名 */
  industry: string;
  /** 对上板块清单里的东财板块代码(BKxxxx);没对上或行业是「未分组」时是 null */
  board_code: string | null;
  stocks: TreemapStock[];
}
export interface TreemapTotals {
  up: number | null;
  down: number | null;
  flat: number | null;
  /** 停牌 / 无报价的只数(和 up / down / flat 分开计,不混进平盘);一只都没读到时是 null,不写 0 */
  suspended: number | null;
  /** 只数合计:端点报了全市场总数就用它,没报就是分组里读到的只数;一只都没读到时是 null,不写 0 */
  count: number | null;
}
export interface TreemapSnapshot {
  /** 快照取到的时刻(ISO);复用缓存时是**原来那次**取到的时刻 */
  fetched_at: string | null;
  /** fetched_at 的北京时间 HH:MM;解析不了是 null */
  clock: string | null;
  /** 快照已经过了几分钟(取视图运行时刻 − fetched_at);算不出是 null */
  age_minutes: number | null;
  /** 这次用的是不是复用的快照(没重新取数) */
  cached: boolean;
}
export interface TreemapResult {
  available: boolean;
  reason: string | null;
  /** 这次用的是哪个面积口径 */
  metric: TreemapMetric;
  /** 口径范围,照实写在页面上 */
  universe: string;
  generated_at: string;
  groups: TreemapGroup[];
  totals: TreemapTotals;
  snapshot: TreemapSnapshot;
  /** 行业名没读到的只数(端点报的全市场总数 − 分组里读到的只数);端点没报总数时是 null */
  uncategorized: number | null;
  summary: string; note: string; timeliness: string;
  gaps: string[]; source: string;
}

// ── 信封读取 ──
interface Envelope { status?: unknown; extra?: unknown; missing?: unknown }
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function extraOf<T>(env: Envelope | null, key: string): T | null {
  const extra = env?.extra;
  if (!extra || typeof extra !== "object") return null;
  const v = (extra as Record<string, unknown>)[key];
  return v === undefined || v === null ? null : (v as T);
}

/** 端点的分组结构:extra.groups = [{industry, board_code, stocks:[{code, name, pct, mcap, amount, …}]}] */
interface RawStock { code?: unknown; name?: unknown; pct?: unknown; mcap?: unknown; amount?: unknown }
interface RawGroup { industry?: unknown; board_code?: unknown; stocks?: unknown }

/** metric 选 area 字段:total_mv → mcap(f20 元),amount → amount(f6 元)。pct = null 的就是停牌 / 无报价 */
function groupsOf(env: Envelope | null, metric: TreemapMetric): TreemapGroup[] {
  const raw = extraOf<unknown[]>(env, "groups");
  if (!Array.isArray(raw)) return [];
  const out: TreemapGroup[] = [];
  for (const g of raw) {
    if (!g || typeof g !== "object") continue;
    const rg = g as RawGroup;
    const stocksRaw = Array.isArray(rg.stocks) ? rg.stocks : [];
    const stocks: TreemapStock[] = [];
    for (const s of stocksRaw) {
      if (!s || typeof s !== "object") continue;
      const rs = s as RawStock;
      const code = typeof rs.code === "string" && rs.code ? rs.code : "";
      if (!code) continue;
      const pct = num(rs.pct);
      stocks.push({
        code,
        name: typeof rs.name === "string" && rs.name ? rs.name : code,
        pct,
        area: num(metric === "total_mv" ? rs.mcap : rs.amount),
        suspended: pct === null,
      });
    }
    const board = rg.board_code;
    out.push({
      industry: typeof rg.industry === "string" ? rg.industry : "",
      board_code: typeof board === "string" && board ? board : null,
      stocks,
    });
  }
  return out;
}

/** 涨跌 / 停牌计数全在视图这边算:pct = null 的不进 up / down / flat,单独记 suspended(不填 0) */
function totalsOf(groups: TreemapGroup[], declaredCount: number | null): TreemapTotals {
  const stocks = groups.flatMap((g) => g.stocks);
  const withPct = stocks.filter((s) => s.pct !== null);
  return {
    up: stocks.length ? withPct.filter((s) => s.pct! > 0).length : null,
    down: stocks.length ? withPct.filter((s) => s.pct! < 0).length : null,
    flat: stocks.length ? withPct.length - withPct.filter((s) => s.pct! > 0 || s.pct! < 0).length : null,
    // 一只都没读到时 suspended / count 记 null 不写 0 —— 「共 0 只」和「停牌 0 只」都是把没读到说成读到了 0
    suspended: stocks.length ? stocks.filter((s) => s.suspended).length : null,
    count: declaredCount !== null ? declaredCount : stocks.length || null,
  };
}

function summarize(metric: TreemapMetric, totals: TreemapTotals, uncategorized: number | null, gaps: string[]): string {
  const areaLabel = metric === "total_mv" ? "总市值" : "成交额";
  const bits = [
    `市场云图(面积=${areaLabel}):共 ${totals.count ?? "—"} 只 · 涨 ${totals.up ?? "—"} 跌 ${totals.down ?? "—"} 平 ${totals.flat ?? "—"}` +
    ` · 停牌/无报价 ${totals.suspended ?? "—"}${uncategorized !== null ? ` · 未分组 ${uncategorized}` : ""}`,
  ];
  if (gaps.length) bits.push(`缺口 ${gaps.length} 项(见缺口清单)`);
  return `${bits.join(",")}。`;
}

export async function marketTreemap(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<TreemapResult> {
  const metricRaw = query.metric ?? "total_mv";
  if (metricRaw !== "total_mv" && metricRaw !== "amount") throw new ServiceError("bad_query", `metric 只能是 total_mv 或 amount(收到 ${metricRaw.slice(0, 20)})`);
  const metric: TreemapMetric = metricRaw === "amount" ? "amount" : "total_mv";
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const refresh = query.refresh === "1";
  const consistency: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: TREEMAP_MAX_AGE_MS };
  const gaps: string[] = [];

  // ── 全市场分组(一趟约 60 页;失败 / 没取到逐条写缺口,不填 0) ──
  let env: Envelope | null = null;
  let fetchedAt: string | null = null;
  let cached = false;
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "em_stock_industry_map", consistency, signal, timeout_ms: TREEMAP_FETCH_TIMEOUT_MS });
    env = r.envelope as Envelope;
    fetchedAt = typeof r.fetched_at === "string" && r.fetched_at ? r.fetched_at : null;
    cached = r.cached;
  } catch (e) {
    if (signal.aborted) throw e;
    gaps.push(`市场云图没取到(${noteOf(e)})`);
  }
  const okEnv = env !== null && env.status !== "failed";
  if (env && env.status === "failed") gaps.push(`市场云图没取到(${failedNote(env) || "源没给原因"})`);

  const groups = okEnv ? groupsOf(env, metric) : [];
  if (okEnv && !groups.length) gaps.push("云图一个行业分组都没读到");
  const partial = okEnv && Array.isArray(env?.missing) ? (env!.missing as { reason?: unknown }[]).map((m) => (typeof m.reason === "string" ? m.reason : "")).filter(Boolean)[0] : undefined;
  if (partial) gaps.push(`云图没取全:${partial}`);

  // ── 计数:涨跌 / 停牌在视图这边按分组算;全市场总数以端点报的为准;
  //    「未分组」优先读端点报的(f100 为空归「未分组」组,端点直接给了数),端点没报再按总数差额算 ──
  const stocks = groups.flatMap((g) => g.stocks);
  const declared = okEnv ? extraOf<Record<string, unknown>>(env, "totals") : null;
  const declaredCount = num(declared?.count);
  const declaredUncat = num(declared?.uncategorized);
  const totals = totalsOf(groups, declaredCount);
  const uncategorized = declaredUncat !== null ? declaredUncat : okEnv && declaredCount !== null ? Math.max(0, declaredCount - stocks.length) : null;

  // ── 快照时效:测出来的(取数时刻)+ 声明的(端点缓存 / 复用上限) ──
  let clock: string | null = null;
  let ageMinutes: number | null = null;
  if (fetchedAt) {
    const t = Date.parse(fetchedAt);
    if (Number.isFinite(t)) {
      clock = localClock(new Date(t), SCHEDULE_TZ).hm;
      ageMinutes = Math.max(0, Math.round((now.getTime() - t) / 60_000));
    }
  }

  const available = groups.length > 0 && stocks.length > 0;
  return {
    available,
    reason: available ? null : gaps.length ? `云图没取到或分组是空的(缺口 ${gaps.length} 项)` : "云图分组是空的",
    metric,
    universe: "沪深京A股(含北交所)",
    generated_at: now.toISOString(),
    groups,
    totals,
    snapshot: { fetched_at: fetchedAt, clock, age_minutes: ageMinutes, cached },
    uncategorized,
    summary: summarize(metric, totals, uncategorized, gaps),
    note: MARKET_TREEMAP_NOTE, timeliness: MARKET_TREEMAP_TIMELINESS,
    gaps, source: MARKET_TREEMAP_SOURCE,
  };
}
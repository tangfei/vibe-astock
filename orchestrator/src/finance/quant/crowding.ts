/**
 * 量化研究 · 拥挤与趋同:市场结构集中度 —— 这段行情是普涨还是窄幅抱团,成交集中度在最近历史里处什么分位。
 * 结构读数全部由 quant_market_crowding 端点算(通达信盘后包,单日单源,成交额口径不与东财 / 新浪混比),
 * 视图层只读值、算分位与风格超额,不新增取数端点、不写盘(views.ts 🔴 run 永不写盘)。
 *   ① 当日值:quant_market_crowding {date?} —— 不给 date 时端点自己定最近定稿交易日;
 *      一致性照 board_flow 的当日取数处理(默认 prefer_cache、refresh=1 一律现取;tdx 按日归档没有东财保留期)。
 *   ② 分位:声明 250 日窗口,但 tradeWindow 的 K 线一次取 100 根 → 实际最多回看约 99 个历史日;
 *      历史日只读盘上已有快照(cache_only)——没取过就是没取过(no_snapshot → 跳过),
 *      序列随使用累计("历史越用越长");样本 < 60 天写「样本不足(N=X)」,样本只数真有值的日子;
 *      逐日并发照 history.ts 的 CONCURRENCY 压低。分位口径与 history.ts 的 percentile 一致(小于等于它的比例)。
 *   ③ 风格超额:国证2000 / 中证1000 对沪深300 的 20 / 60 / 120 日超额(百分点),
 *      指数日 K 用 tx_kline(tradeWindow 同款端点),按日期对齐取交集;某指数取不到 → 该行不可用给原因,不拖垮整页。
 * 高换手占比:盘后包没有换手率字段,逐股 baostock 全市场太慢 —— 缺口,不造数。
 * 结构读数描述的是风险状态,不是信号:拥挤不等于价格一定反转;方向读数(条件命中率)是历史同结构日子的
 * 次日上涨频率,算式见 calc/SPEC.md §2e,同样是历史频率读数、不是买卖建议(web 量化研究页统一渲染)。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { klineBars } from "../abnormal.ts";
import { SCHEDULE_TZ, failedNote, pool } from "../schedule.ts";
import { roundTo, tradeWindow, validDate } from "../shortline/history.ts";
import { evsOf, extraOf, grab, isNoSnapshot, numAt, okOf, quantPercentile, sampleNote, whyOf, type Envelope, type Got } from "./envelope.ts";

// ── 三层钉死的视图结果接口(orchestrator 实现、web viewTypes.ts 照抄、整合层核对一致)──
export interface CrowdingReading {
  key: string; label: string; value: number | null; unit: string;
  kind: "pct" | "count" | "score";
  percentile: number | null; sample_days: number; sample_note: string | null;
  formula: string;
}
export interface CrowdingStyleRow {
  code: string; name: string; available: boolean; reason: string | null;
  excess: { d20: number | null; d60: number | null; d120: number | null };
  window_note: string | null;
}
export interface CrowdingStylePool {
  available: boolean; reason: string | null; share: number | null;
  share_percentile: number | null; sample_days: number; sample_note: string | null; index_name: string;
}
export interface CrowdingResult {
  date: string; available: boolean; reason: string | null;
  readings: CrowdingReading[];
  style: { pool: CrowdingStylePool; excess: CrowdingStyleRow[]; benchmark: string };
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}

/** 分位窗口(交易日);tradeWindow 的 K 线一次取 100 根,窗口实际能列出的历史日以此为上限 */
export const PERCENTILE_DAYS = 250;
/** 逐日读快照的并发:照 history.ts 压低,别把取数器打爆 */
const CONCURRENCY = 3;
/** 风格指数(小微盘代理)与基准;超额窗口(交易日) */
export const STYLE_INDICES: readonly { code: string; name: string }[] = [
  { code: "sz399303", name: "国证2000" },
  { code: "sh000852", name: "中证1000" },
];
export const BENCHMARK = "sh000300";
export const BENCHMARK_NAME = "沪深300";
export const EXCESS_WINDOWS = [20, 60, 120] as const;
const EXCESS_KEY: Record<(typeof EXCESS_WINDOWS)[number], "d20" | "d60" | "d120"> = { 20: "d20", 60: "d60", 120: "d120" };
/** 指数日 K:tradeWindow 同款端点与参数;120 日窗口要 121+ 个对齐交易日,留对齐余量 → count 320 */
const EXCESS_KLINE_COUNT = 320;
const EXCESS_KLINE_MAX_AGE_MS = 5 * 60_000;
/** 风格池名(信封没给 result.pool.index_name 时用这个) */
const POOL_INDEX_NAME = "国证2000";

export const CROWDING_SOURCE = "通达信盘后包横截面(quant_market_crowding,单日单源)+ 国证2000 成分(指数官网)+ 指数日 K(tx_kline);成交额口径不与东财 / 新浪混比";
export const CROWDING_NOTE = "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);拥挤是风险状态描述,不等于价格一定反转;历史频率读数,不是买卖建议";
export const CROWDING_TIMELINESS =
  "通达信盘后包按日发布(当天 17 点前不算定稿,端点自己定最近定稿交易日);分位历史从上线日起按取数快照逐日累计(cache_only),样本不足写样本天数;页面默认读缓存,refresh=1 现取。";

/** 固定缺口清单:每一条都是"这页现在看不见什么、为什么、拿什么替代",不是占位 */
export const CROWDING_GAPS: readonly string[] = [
  "北向资金历史:2024-08 起披露调整,日度净买与个股持股退出历史,只剩盘中分钟累计净买",
  "万得微盘股指数(8841431.WI)为 Wind 专属,零鉴权源拿不到,用国证2000 做小微盘代理",
  "中证2000 K 线仅东财 push2his 一路,间歇不可达且无零鉴权兜底,MVP 不进",
  "L2 / tick 历史不可得,仅当日快照",
  "私募量化归因:备案类型字段分不清量化,无公开源",
  "龙虎榜席位官方标签无公开源,社区观测标签只能做参考",
  "高换手占比:通达信盘后包没有换手率字段,逐股 baostock 全市场太慢,列为缺口不造数",
  "分位历史从上线日起按取数快照逐日累计(cache_only),样本不足 60 天写「样本不足(N=X)」",
  "个股拥挤记分卡、残差成对相关、席位标签库、股指期货基差 = 二期",
];

interface ReadingDef { key: string; label: string; unit: string; kind: CrowdingReading["kind"]; formula: string }
/** 九项结构读数:分母 / 口径 / 来源写进每条 formula —— 信封证据的 note 与这里同源,视图层不改口径 */
const READING_DEFS: readonly ReadingDef[] = [
  { key: "top1_share", label: "前 1% 只数成交额占比", unit: "%", kind: "pct",
    formula: "成交额前 1% 只数(向上取整)的成交额 ÷ 全市场成交额 × 100;分母 = 当日有成交的沪深京 A 股成交额合计;来源:通达信盘后包(quant_market_crowding),单日单源不混比" },
  { key: "top5_share", label: "前 5% 只数成交额占比", unit: "%", kind: "pct",
    formula: "成交额前 5% 只数(向上取整)的成交额 ÷ 全市场成交额 × 100;分母同前 1%;来源:通达信盘后包(quant_market_crowding)" },
  { key: "top10_share", label: "前 10% 只数成交额占比", unit: "%", kind: "pct",
    formula: "成交额前 10% 只数(向上取整)的成交额 ÷ 全市场成交额 × 100;分母同前 1%;来源:通达信盘后包(quant_market_crowding)" },
  { key: "hhi", label: "成交额 HHI", unit: "小数", kind: "score",
    formula: "Σ(个股成交额 ÷ 全市场成交额)²,赫芬达尔指数,无量纲;来源:通达信盘后包(quant_market_crowding)" },
  { key: "effective_n", label: "有效成交只数", unit: "只", kind: "count",
    formula: "= 1 ÷ HHI,等价于多少只成交额相同的股票;视图直读端点值不换算;来源:通达信盘后包(quant_market_crowding)" },
  { key: "gini", label: "成交额基尼系数", unit: "小数", kind: "score",
    formula: "按成交额升序的基尼系数(0~1,升序公式),无量纲;来源:通达信盘后包(quant_market_crowding)" },
  { key: "up_share", label: "上涨家数占比", unit: "%", kind: "pct",
    formula: "上涨家数 ÷(涨+跌+平)家数 × 100;收盘价或前收没值的行不进分母;来源:通达信盘后包(quant_market_crowding)" },
  { key: "amount_up_share", label: "上涨股成交额占比", unit: "%", kind: "pct",
    formula: "上涨股的成交额 ÷ 全市场成交额 × 100;分母同集中度;来源:通达信盘后包(quant_market_crowding)" },
  { key: "leadership_spread", label: "龙头领先度", unit: "个百分点", kind: "pct",
    formula: "成交额前十分位的加权涨跌幅 − 其余行涨跌幅中位数,单位百分点;来源:通达信盘后包(quant_market_crowding)" },
];

/** 读一项拥挤值:证据就是 AI 那边能引用的同一份数;没给 → null,不造 */
function crowdField(env: Envelope | null, field: string): number | null {
  return numAt(evsOf(env), field);
}

interface PoolInfo { available: boolean | null; reason: string | null; index_name: string }
/** 风格池结构在 extra.result.pool(计算型端点的信封约定):池失败时 reason 照抄,池名以端点给的为准 */
function poolInfoOf(env: Envelope | null): PoolInfo {
  const res = extraOf<{ pool?: { available?: unknown; reason?: unknown; index_name?: unknown } }>(env, "result");
  const p = res && typeof res === "object" ? res.pool : undefined;
  return {
    available: p && typeof p.available === "boolean" ? p.available : null,
    reason: p && typeof p.reason === "string" && p.reason ? p.reason : null,
    index_name: p && typeof p.index_name === "string" && p.index_name ? p.index_name : POOL_INDEX_NAME,
  };
}

interface DayVals { date: string; vals: Record<string, number | null>; pool: number | null }

interface BarsGot { map: Map<string, number>; note: string | null }
async function indexBars(ctx: ServiceContext, code: string, cons: Consistency, signal: AbortSignal): Promise<BarsGot> {
  const got = await grab(ctx, { endpoint: "tx_kline", symbol: code, args: { count: EXCESS_KLINE_COUNT }, consistency: cons }, signal);
  if (!okOf(got)) return { map: new Map(), note: whyOf(got) };
  const bars = klineBars(ctx, got.env, got.out_dir);
  if (!bars.length) return { map: new Map(), note: failedNote(got.env) || "日 K 里没有可用的 bar" };
  return { map: new Map(bars.map((b) => [b.date, b.close])), note: null };
}

/** 风格超额:日期对齐取交集,超额 =(指数窗口收益 − 基准同窗口收益)× 100 百分点;窗口 bar 不够 → 该窗口 null + 说明 */
async function excessRows(ctx: ServiceContext, refresh: boolean, signal: AbortSignal): Promise<CrowdingStyleRow[]> {
  const cons: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: EXCESS_KLINE_MAX_AGE_MS };
  const bars = new Map<string, BarsGot>();
  await pool([BENCHMARK, ...STYLE_INDICES.map((s) => s.code)], CONCURRENCY, async (code) => {
    bars.set(code, await indexBars(ctx, code, cons, signal));
  });
  const bench = bars.get(BENCHMARK)!;
  const emptyExcess = { d20: null, d60: null, d120: null };
  return STYLE_INDICES.map((s): CrowdingStyleRow => {
    const own = bars.get(s.code)!;
    if (!own.map.size) return { code: s.code, name: s.name, available: false, reason: own.note ?? "日 K 没取到", excess: emptyExcess, window_note: null };
    if (!bench.map.size) return { code: s.code, name: s.name, available: false, reason: `基准(${BENCHMARK_NAME})日 K 没取到${bench.note ? `(${bench.note})` : ""},超额收益没算`, excess: emptyExcess, window_note: null };
    const common = [...own.map.keys()].filter((d) => bench.map.has(d)).sort();
    const last = common.length - 1;
    const win = (w: number): number | null => {
      if (last - w < 0) return null;
      const rOwn = own.map.get(common[last])! / own.map.get(common[last - w])! - 1;
      const rBench = bench.map.get(common[last])! / bench.map.get(common[last - w])! - 1;
      return roundTo((rOwn - rBench) * 100, 2);
    };
    const excess = { d20: win(20), d60: win(60), d120: win(120) };
    const lack = EXCESS_WINDOWS.filter((w) => excess[EXCESS_KEY[w]] === null);
    return {
      code: s.code, name: s.name, available: true, reason: null, excess,
      window_note: lack.length ? `${lack.join(" / ")} 日窗口:日期对齐后公共交易日不够(需 ${lack.map((w) => w + 1).join(" / ")} 个,只有 ${common.length} 个),没算` : null,
    };
  });
}

/** 一句话结构读数:集中度 + 分位 + 宽度;取不到的不写,不拿 0 冒充 */
function summarizeCrowding(date: string, readings: CrowdingReading[]): string {
  const by = new Map(readings.map((r) => [r.key, r]));
  const bits: string[] = [];
  const t10 = by.get("top10_share");
  if (t10 && t10.value !== null) {
    // 分位上线是 0~1(口径同 history.ts 的 percentile);summary 是给人看的话,照页面表头的「0~100」写整数
    bits.push(`成交额前 10% 只数占 ${t10.value}%,${t10.percentile !== null ? `处 ${t10.sample_days} 日分位 ${Math.round(t10.percentile * 100)}` : `分位样本不足(N=${t10.sample_days})`}`);
  }
  const up = by.get("up_share");
  if (up && up.value !== null) bits.push(`上涨占比 ${up.value}%`);
  const lead = by.get("leadership_spread");
  if (lead && lead.value !== null) bits.push(`龙头领先度 ${lead.value} 个百分点`);
  return bits.length ? `${date}:${bits.join(";")}。` : `${date}:当日结构读数没取到(原因见 reason 与缺口清单)。`;
}

/** 一项读数的值 + 分位三件:hist 只数真有值的日子 —— sample_days、分位与样本说明才对得上(没值的日子不算样本) */
function readingOf(series: DayVals[], def: ReadingDef, dayGot: Got, dayOk: boolean): CrowdingReading {
  const value = dayOk ? crowdField(dayGot.env, def.key) : null;
  const hist = series.map((h) => h.vals[def.key] ?? null).filter((v): v is number => v !== null);
  return {
    key: def.key, label: def.label, value, unit: def.unit, kind: def.kind,
    percentile: quantPercentile(value, hist), sample_days: hist.length,
    sample_note: sampleNote(hist.length), formula: def.formula,
  };
}

/** 风格区:池占比(国证2000 代理)用同一条累计序列的分位;池失败不致命,集中度读数照出 */
function poolBlock(series: DayVals[], dayGot: Got, dayOk: boolean, excess: CrowdingStyleRow[]): CrowdingResult["style"] {
  const share = dayOk ? crowdField(dayGot.env, "pool_amount_share") : null;
  const hist = series.map((h) => h.pool).filter((v): v is number => v !== null);
  const info = poolInfoOf(dayGot.env);
  const poolAvailable = dayOk && (info.available ?? share !== null);
  return {
    pool: {
      available: poolAvailable,
      reason: poolAvailable ? null : !dayOk ? whyOf(dayGot) : info.reason ?? whyOf(dayGot),
      share,
      share_percentile: quantPercentile(share, hist),
      sample_days: hist.length,
      sample_note: sampleNote(hist.length),
      index_name: info.index_name,
    },
    excess, benchmark: BENCHMARK,
  };
}

export async function quantCrowding(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<CrowdingResult> {
  const dateArg = query.date ?? "";
  if (dateArg !== "" && !validDate(dateArg)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const today = localClock(now, SCHEDULE_TZ).day;
  if (dateArg !== "" && dateArg > today) throw new ServiceError("bad_query", `${dateArg} 还没到`);
  const refresh = query.refresh === "1";
  const gaps: string[] = [...CROWDING_GAPS];

  // ① 当日值:不给 date → 端点自己定最近定稿交易日。tdx 盘后包按日归档、能回溯到 2022 年,
  //    没有东财那种 28 天保留期 → 不走 retentionFloor 的 cache_only 强制,照 board_flow 的当日取数
  const dayCons: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache" };
  const dayGot = await grab(ctx, { endpoint: "quant_market_crowding", args: dateArg ? { date: dateArg } : {}, consistency: dayCons }, signal);
  const dayOk = okOf(dayGot);
  const anchor = (dayOk ? extraOf<string>(dayGot.env, "date") : null) || dateArg || today;

  // ② 分位:tradeWindow 枚举交易日,历史日只读快照(cache_only)—— 没缓存过就跳过,序列随使用累计
  const { window, gap } = await tradeWindow(ctx, anchor, PERCENTILE_DAYS, signal);
  if (gap) gaps.push(gap);
  const past = window.filter((d) => d !== anchor);
  let otherFails = 0;
  const otherNotes = new Set<string>();
  const walked = await pool(past, CONCURRENCY, async (d): Promise<DayVals | null> => {
    const got = await grab(ctx, { endpoint: "quant_market_crowding", args: { date: d }, consistency: { mode: "cache_only" } }, signal);
    if (okOf(got)) {
      const vals: Record<string, number | null> = {};
      for (const def of READING_DEFS) vals[def.key] = crowdField(got.env, def.key);
      return { date: d, vals, pool: crowdField(got.env, "pool_amount_share") };
    }
    if (!isNoSnapshot(got.err)) { otherFails += 1; if (got.note) otherNotes.add(got.note); }
    return null;
  });
  const series = walked.filter((h): h is DayVals => h !== null);
  if (otherFails) gaps.push(`历史里有 ${otherFails} 天不是「没缓存」而是别的没取到(${[...otherNotes].slice(0, 2).join(";") || "原因没给"}),跳过`);

  const readings = READING_DEFS.map((def) => readingOf(series, def, dayGot, dayOk));
  // ③ 风格:池占比分位与集中度同一套累计口径;超额各行取不到只写自己的原因,不拖垮整页
  const excess = await excessRows(ctx, refresh, signal);
  const style = poolBlock(series, dayGot, dayOk, excess);

  const available = dayOk && readings.some((r) => r.value !== null);
  const reason = available ? null : !dayOk ? `当日拥挤读数没取到(${whyOf(dayGot)})` : "当日结构读数一条都没取到(信封里没有这些字段)";
  return {
    date: anchor, available, reason, readings, style,
    gaps, summary: summarizeCrowding(anchor, readings), note: CROWDING_NOTE,
    timeliness: CROWDING_TIMELINESS, source: CROWDING_SOURCE, generated_at: now.toISOString(),
  };
}
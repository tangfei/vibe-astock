/**
 * 四度空间(TPO / Time Price Opportunity,Market Profile):指数 / 个股分钟 K 线某交易日的日内分布,
 * 与日 / 周 / 月 K 线的跨期合成剖面(每根 K 线一列)。
 * 分布全部由 tpo_profile 计算端点算(腾讯 K 线 → calc.tpo.tpo_profile,确定性口径见 calc/SPEC.md §2d),
 * 方向读数是条件命中率(calc.tpo.conditional_up_rate,算式与样本数见 calc/SPEC.md §2e),
 * 视图层只读值、拼结果,不重新计算(views.ts 🔴 run 永不写盘)。
 *   ① 参数:symbol(沪深 6 位代码,缺省 sh000001)、day(缺省 = 端点定的最新有数据的一天 / 末根)、
 *      period(m1 / m5 / m15 / m30 / m60 / day / week / month,缺省 m5)、refresh(=1 现取)。
 *   ② 一致性:默认 prefer_cache(5 分钟时效上限 —— 分钟 / 当日数据盘中会变);refresh=1 一律 fresh。
 *   ③ 降级:窗口外的日子 / 非交易日 / 没收盘 → 端点信封自己给原因,视图照抄进 reason,不拿 0 冒充;
 *      盘中(当日最后一根 < 15:00 / 当期没走完)也出结果,settled=false 写明「数字还会变」。
 * 分布描述的是字母落在哪些价格桶,不是信号:POC / 价值区域 / IB 都是事后分布,不预示后续走势;
 * 方向读数只给条件命中率(历史同结构日子的次日上涨率 + 样本数),是历史频率读数、不是预测,同样不荐股。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { failedNote, SCHEDULE_TZ } from "../schedule.ts";
import { roundTo, validDate } from "../shortline/history.ts";
import { extraOf, grab, okOf, whyOf, type Got } from "../quant/envelope.ts";

// ── 三层钉死的视图结果接口(orchestrator 实现、web tpo/viewTypes.ts 照抄、整合层核对一致)──

/** calc.tpo.tpo_profile 的完整信封(计算端点 extra.result.profile 原样带出) */
export interface TpoCalcEnvelope {
  status: string; value: number | null; unit: string; reason: string | null; details: TpoDetails | null;
}
export interface TpoRow { idx: number; low: number; high: number; mid: number; count: number; letters: string[] }
export interface TpoColumn { index: number; letter: string; time: string }
export interface TpoDetails {
  bars: number;
  day: { low: number; high: number; mid: number; first_time: string; last_time: string };
  bucket: number; bucket_mode: string; base: number;
  rows: TpoRow[]; columns: TpoColumn[]; row_counts: number[]; total_letters: number;
  poc: { idx: number; low: number; high: number; mid: number; count: number; letters: string[] };
  value_area: { lo_idx: number; hi_idx: number; val: number; vah: number; letters: number; coverage: number; target: number };
  ib: { minutes: number; first_time: string; bars: number; high: number; low: number; basis: string };
  hvn_rows: number[]; lvn_rows: number[];
  gaps: { from_idx: number; to_idx: number }[];
  params: Record<string, unknown>;
}
/** calc.tpo.conditional_up_rate 的信封(端点把 details 摊平到顶层;渲染照 web DirectionReadCard) */
export interface TpoDirectionCondition { key: string; label: string; state: boolean; samples: number; up_rate: number | null; up_count: number | null }
export interface TpoDirection {
  status?: string; reason?: string | null;
  conditions?: TpoDirectionCondition[];
  lookback?: number; min_samples?: number; bars?: number;
  first_date?: string; last_date?: string;
}
/** 计算端点 extra.result:build_tpo_profile 的返回(腾讯 K 线窗口 + calc 信封 + 方向读数) */
export interface TpoEndpointResult {
  code: string; day: string; period: string; unit: string; settled: boolean; bars: number;
  window: { first: string; last: string; bars: number };
  profile: TpoCalcEnvelope;
  direction: TpoDirection | null; direction_error: string | null;
  source_url: string; calc_version: string;
}
export interface TpoResult {
  symbol: string; day: string; period: string; unit: string;
  available: boolean; reason: string | null; settled: boolean;
  bars: number | null;
  window: { first: string; last: string; bars: number } | null;
  profile: TpoCalcEnvelope | null;
  direction: TpoDirection | null; direction_error: string | null;
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}

/** 缺省标的:上证指数 */
export const TPO_DEFAULT_SYMBOL = "sh000001";
/** 档位:分钟档(腾讯分钟线)+ 日 / 周 / 月档(跨期合成剖面);与取数层 sources/tpo.py 的 PERIODS 同一套 */
export const TPO_PERIODS = ["m1", "m5", "m15", "m30", "m60", "day", "week", "month"] as const;
const TPO_DEFAULT_PERIOD = "m5";
const TPO_INTRADAY_PERIODS: ReadonlySet<string> = new Set(["m1", "m5", "m15", "m30", "m60"]);
/** 日 / 周 / 月档?跨期合成剖面(每根 K 线一列),settled / IB / 时效口径都跟分钟档不同 */
export function isMultiPeriod(period: string): boolean { return !TPO_INTRADAY_PERIODS.has(period); }
/** 档位的页面叫法:分钟档「m5 分钟」;日 / 周 / 月档「日 K / 周 K / 月 K」 */
export function tpoPeriodLabel(period: string): string {
  if (period === "day") return "日 K";
  if (period === "week") return "周 K";
  if (period === "month") return "月 K";
  return `${period} 分钟`;
}
/** 缓存时效上限:分钟 / 当日数据盘中会变,5 分钟内的快照照用,再旧就现取 */
const TPO_CACHE_MAX_AGE_MS = 5 * 60_000;

export const TPO_SOURCE = "腾讯分钟 K 线(tx_kline 同源,最近 320 根)→ calc.tpo.tpo_profile(自动桶宽 / 70% 价值区域 / IB 30 分钟);分钟只有不复权;指数报点、个股报元";
export const TPO_SOURCE_MULTI = "腾讯日 / 周 / 月 K 线(默认前复权 qfq,最多 640 根)+ 日 K 条件命中率 → calc.tpo.tpo_profile / conditional_up_rate;指数报点、个股报元";
export const TPO_NOTE = "时间价格分布,不是信号 —— POC / 价值区域 / IB / HVN / LVN 都是字母落点的事后分布,不预示后续走势、不构成买卖建议;分布算式见 calc/SPEC.md §2d;方向读数是条件命中率(条件 + 最新一根是否满足 + 历史同结构日子的次日上涨率 + 样本数,算式与样本数见 calc/SPEC.md §2e),是历史频率读数、不是预测";
export const TPO_TIMELINESS =
  "腾讯分钟线只给最近 320 根,窗口天数随档位变(m5 ≈ 6.7 个交易日、m1 ≈ 1.3 天、m15 ≈ 20 天、m30 ≈ 40 天、m60 ≈ 80 天),窗口外的日子如实报缺口;盘中也出结果,当日最后一根 ≥ 15:00 才算收完(settled);页面默认读缓存(5 分钟时效),refresh=1 现取。";
export const TPO_TIMELINESS_MULTI =
  "腾讯日 / 周 / 月 K 线最多回看 640 根(日 ≈ 2.6 年、周 ≈ 12 年、月 ≈ 53 年),窗口外的周期如实报缺口;日 / 周 / 月档默认前复权(qfq);末根所在周期没走完 = 未收完(settled=false,数字还会变);方向读数固定按日 K 算(最近 160 根),与档位无关;页面默认读缓存(5 分钟时效),refresh=1 现取。";

/** 固定缺口清单:每一条都是「这页现在看不见什么、为什么」,不是占位 */
export const TPO_GAPS: readonly string[] = [
  "腾讯分钟线只给最近 320 根:窗口天数随档位变(m5 ≈ 6.7 个交易日、m1 ≈ 1.3 天、m15 ≈ 20 天、m30 ≈ 40 天、m60 ≈ 80 天),更早的日子取不到,如实报缺口不造数",
  "北交所不支持(腾讯分钟线为空)",
  "分钟 K 线只有不复权价:除权除息日分布在价格上有跳空",
  "IB / HVN / LVN / 价值区域阈值固定(IB 30 分钟、70% 字母、1.5× / 0.5× 密度倍率):改口径 = 改 calc 版本,不在视图层调",
];
export const TPO_GAPS_MULTI: readonly string[] = [
  "腾讯日 / 周 / 月 K 线最多回看 640 根(日 ≈ 2.6 年、周 ≈ 12 年、月 ≈ 53 年),更早的周期取不到,如实报缺口不造数",
  "北交所不支持(腾讯日 / 周 / 月 K 线同样为空)",
  "日 / 周 / 月档默认前复权(qfq):除权除息日分布在价格上连续,但高分红股的早年价格可能被等差复权减成负数(腾讯 K 线接口自己会拒 ≤0)",
  "IB / HVN / LVN / 价值区域阈值固定(70% 字母、1.5× / 0.5× 密度倍率);日 / 周 / 月档 IB = 首根 K 线高低:改口径 = 改 calc 版本,不在视图层调",
];

function tpoStrings(period: string): { gaps: readonly string[]; timeliness: string; source: string } {
  return isMultiPeriod(period)
    ? { gaps: TPO_GAPS_MULTI, timeliness: TPO_TIMELINESS_MULTI, source: TPO_SOURCE_MULTI }
    : { gaps: TPO_GAPS, timeliness: TPO_TIMELINESS, source: TPO_SOURCE };
}

/** 一句话分布读数:POC / 价值区域 / IB / 收没收完;取不到的不写,不拿 0 冒充 */
function summarizeTpo(symbol: string, day: string, res: TpoEndpointResult): string {
  const d = res.profile.details;
  if (!d) return `${day} ${symbol}:${res.profile.reason || "分布没算出来"}。`;
  const cov = Math.round(d.value_area.coverage * 1000) / 10;
  const multi = isMultiPeriod(res.period);
  const settled = res.settled
    ? (multi ? "末根已收完" : "当日已收完")
    : (multi ? "末根未收完,数字还会变" : "盘中,数字还会变");
  const ib = d.ib.basis === "first_bar"
    ? `IB(首根 K 线高低) ${roundTo(d.ib.low, 3)} ~ ${roundTo(d.ib.high, 3)}${res.unit}`
    : `IB ${roundTo(d.ib.low, 3)} ~ ${roundTo(d.ib.high, 3)}${res.unit}`;
  return (
    `${day} ${symbol} · ${tpoPeriodLabel(res.period)} · ${res.bars} 根(${settled}):` +
    `POC ${roundTo(d.poc.mid, 3)}${res.unit}(字母 ${d.poc.count} 个);` +
    `价值区域 ${roundTo(d.value_area.val, 3)} ~ ${roundTo(d.value_area.vah, 3)}${res.unit}(覆盖 ${cov}% 字母);` +
    `${ib};` +
    `网格 ${d.rows.length} 行 × ${d.columns.length} 列,缺口 ${d.gaps.length} 段。`
  );
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 信封 → 视图结果:取不到 / 信封没给 result / profile 没算出来 → available false + 原因,不拿空网格冒充 */
function reshape(got: Got, symbol: string, dayArg: string, period: string, now: Date): TpoResult {
  const strs = tpoStrings(period);
  const base = {
    symbol, period,
    gaps: [...strs.gaps], note: TPO_NOTE, timeliness: strs.timeliness, source: strs.source,
    generated_at: now.toISOString(),
  };
  if (!okOf(got)) {
    return { ...base, day: dayArg, unit: "", available: false, reason: `分布没取到(${whyOf(got)})`, settled: false, bars: null, window: null, profile: null, direction: null, direction_error: null, summary: `${dayArg || symbol}:分布没取到(原因见 reason 与缺口清单)。` };
  }
  const res = extraOf<TpoEndpointResult>(got.env, "result");
  if (!res || typeof res !== "object" || !res.profile || typeof res.profile !== "object") {
    return { ...base, day: dayArg, unit: "", available: false, reason: "信封里没给分布结果(端点契约没对上)", settled: false, bars: null, window: null, profile: null, direction: null, direction_error: null, summary: `${dayArg || symbol}:分布没取到(信封没给结果)。` };
  }
  const direction = res.direction ?? null;
  const directionError = typeof res.direction_error === "string" ? res.direction_error : null;
  if (res.profile.status !== "ok" || !res.profile.details) {
    return { ...base, day: res.day || dayArg, unit: res.unit || "", available: false, reason: `分布没算出来(${res.profile.reason || failedNote(got.env) || "原因没给"})`, settled: res.settled === true, bars: num(res.bars), window: res.window ?? null, profile: res.profile, direction, direction_error: directionError, summary: `${res.day || dayArg} ${symbol}:分布没算出来(${res.profile.reason || "原因没给"})。` };
  }
  const day = res.day || dayArg;
  return {
    ...base, day, unit: res.unit || res.profile.unit || "",
    available: true, reason: null, settled: res.settled === true,
    bars: num(res.bars), window: res.window ?? null, profile: res.profile,
    direction, direction_error: directionError,
    summary: summarizeTpo(symbol, day, res),
  };
}

export async function tpoProfile(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<TpoResult> {
  const symbol = String(query.symbol ?? "").trim().toLowerCase() || TPO_DEFAULT_SYMBOL;
  if (!/^(?:sh|sz)\d{6}$/.test(symbol)) throw new ServiceError("bad_query", "symbol 要写沪深 6 位代码(如 sh000001 / sz300308;北交所不支持)");
  const dayArg = query.day ?? "";
  if (dayArg !== "" && !validDate(dayArg)) throw new ServiceError("bad_query", "day 要写成 YYYY-MM-DD");
  const today = localClock(now, SCHEDULE_TZ).day;
  if (dayArg !== "" && dayArg > today) throw new ServiceError("bad_query", `${dayArg} 还没到`);
  const period = (query.period ?? "").trim().toLowerCase() || TPO_DEFAULT_PERIOD;
  if (!(TPO_PERIODS as readonly string[]).includes(period)) throw new ServiceError("bad_query", `period 只能是 ${TPO_PERIODS.join(" / ")}(分钟档 + 日 / 周 / 月档)`);
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const refresh = query.refresh === "1";

  const cons: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: TPO_CACHE_MAX_AGE_MS };
  const args: Record<string, unknown> = { period };
  if (dayArg) args.day = dayArg;
  const got = await grab(ctx, { endpoint: "tpo_profile", symbol, args, consistency: cons }, signal);
  return reshape(got, symbol, dayArg, period, now);
}
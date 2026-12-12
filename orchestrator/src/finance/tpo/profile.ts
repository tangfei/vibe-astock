/**
 * 四度空间(TPO / Time Price Opportunity,Market Profile):某指数 / 个股某交易日分钟 K 线的时间价格分布。
 * 分布全部由 tpo_profile 计算端点算(腾讯分钟 K 线 → calc.tpo.tpo_profile,确定性口径见 calc/SPEC.md §2d),
 * 视图层只读值、拼结果,不重新计算(views.ts 🔴 run 永不写盘)。
 *   ① 参数:symbol(沪深 6 位代码,缺省 sh000001)、day(缺省 = 端点定的最新有分钟数据交易日)、
 *      period(m1 / m5 / m15 / m30 / m60,缺省 m5)、refresh(=1 现取)。
 *   ② 一致性:默认 prefer_cache(5 分钟时效上限 —— 分钟数据盘中会变);refresh=1 一律 fresh。
 *   ③ 降级:窗口外的日子 / 非交易日 / 没收盘 → 端点信封自己给原因,视图照抄进 reason,不拿 0 冒充;
 *      盘中(当日最后一根 < 15:00)也出结果,settled=false 写明「数字还会变」。
 * 分布描述的是当天字母落在哪些价格桶,不是信号:POC / 价值区域 / IB 都是事后分布,不预示后续走势。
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
  ib: { minutes: number; first_time: string; bars: number; high: number; low: number };
  hvn_rows: number[]; lvn_rows: number[];
  gaps: { from_idx: number; to_idx: number }[];
  params: Record<string, unknown>;
}
/** 计算端点 extra.result:build_tpo_profile 的返回(腾讯分钟线窗口 + calc 信封) */
export interface TpoEndpointResult {
  code: string; day: string; period: string; unit: string; settled: boolean; bars: number;
  window: { first: string; last: string; bars: number };
  profile: TpoCalcEnvelope;
  source_url: string; calc_version: string;
}
export interface TpoResult {
  symbol: string; day: string; period: string; unit: string;
  available: boolean; reason: string | null; settled: boolean;
  bars: number | null;
  window: { first: string; last: string; bars: number } | null;
  profile: TpoCalcEnvelope | null;
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}

/** 缺省标的:上证指数 */
export const TPO_DEFAULT_SYMBOL = "sh000001";
/** 分钟档(腾讯分钟线);与取数层 sources/tpo.py 的 PERIODS 同一套 */
export const TPO_PERIODS = ["m1", "m5", "m15", "m30", "m60"] as const;
const TPO_DEFAULT_PERIOD = "m5";
/** 缓存时效上限:分钟数据盘中会变,5 分钟内的快照照用,再旧就现取 */
const TPO_CACHE_MAX_AGE_MS = 5 * 60_000;

export const TPO_SOURCE = "腾讯分钟 K 线(tx_kline 同源,最近 320 根)→ calc.tpo.tpo_profile(自动桶宽 / 70% 价值区域 / IB 30 分钟);分钟只有不复权;指数报点、个股报元";
export const TPO_NOTE = "时间价格分布,不是信号 —— POC / 价值区域 / IB / HVN / LVN 都是当天字母落点的事后分布,不预示后续走势、不构成买卖建议;每个数字的算式见 calc/SPEC.md §2d";
export const TPO_TIMELINESS =
  "腾讯分钟线只给最近 320 根,窗口天数随档位变(m5 ≈ 6.7 个交易日、m1 ≈ 1.3 天、m15 ≈ 20 天、m30 ≈ 40 天、m60 ≈ 80 天),窗口外的日子如实报缺口;盘中也出结果,当日最后一根 ≥ 15:00 才算收完(settled);页面默认读缓存(5 分钟时效),refresh=1 现取。";

/** 固定缺口清单:每一条都是「这页现在看不见什么、为什么」,不是占位 */
export const TPO_GAPS: readonly string[] = [
  "腾讯分钟线只给最近 320 根:窗口天数随档位变(m5 ≈ 6.7 个交易日、m1 ≈ 1.3 天、m15 ≈ 20 天、m30 ≈ 40 天、m60 ≈ 80 天),更早的日子取不到,如实报缺口不造数",
  "北交所不支持(腾讯分钟线为空)",
  "分钟 K 线只有不复权价:除权除息日分布在价格上有跳空",
  "IB / HVN / LVN / 价值区域阈值固定(IB 30 分钟、70% 字母、1.5× / 0.5× 密度倍率):改口径 = 改 calc 版本,不在视图层调",
];

/** 一句话分布读数:POC / 价值区域 / IB / 收没收完;取不到的不写,不拿 0 冒充 */
function summarizeTpo(symbol: string, day: string, res: TpoEndpointResult): string {
  const d = res.profile.details;
  if (!d) return `${day} ${symbol}:${res.profile.reason || "分布没算出来"}。`;
  const cov = Math.round(d.value_area.coverage * 1000) / 10;
  const settled = res.settled ? "当日已收完" : "盘中,数字还会变";
  return (
    `${day} ${symbol} · ${res.period} 分钟 · ${res.bars} 根(${settled}):` +
    `POC ${roundTo(d.poc.mid, 3)}${res.unit}(字母 ${d.poc.count} 个);` +
    `价值区域 ${roundTo(d.value_area.val, 3)} ~ ${roundTo(d.value_area.vah, 3)}${res.unit}(覆盖 ${cov}% 字母);` +
    `IB ${roundTo(d.ib.low, 3)} ~ ${roundTo(d.ib.high, 3)}${res.unit};` +
    `网格 ${d.rows.length} 行 × ${d.columns.length} 列,缺口 ${d.gaps.length} 段。`
  );
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 信封 → 视图结果:取不到 / 信封没给 result / profile 没算出来 → available false + 原因,不拿空网格冒充 */
function reshape(got: Got, symbol: string, dayArg: string, period: string, now: Date): TpoResult {
  const base = {
    symbol, period,
    gaps: [...TPO_GAPS], note: TPO_NOTE, timeliness: TPO_TIMELINESS, source: TPO_SOURCE,
    generated_at: now.toISOString(),
  };
  if (!okOf(got)) {
    return { ...base, day: dayArg, unit: "", available: false, reason: `分布没取到(${whyOf(got)})`, settled: false, bars: null, window: null, profile: null, summary: `${dayArg || symbol}:分布没取到(原因见 reason 与缺口清单)。` };
  }
  const res = extraOf<TpoEndpointResult>(got.env, "result");
  if (!res || typeof res !== "object" || !res.profile || typeof res.profile !== "object") {
    return { ...base, day: dayArg, unit: "", available: false, reason: "信封里没给分布结果(端点契约没对上)", settled: false, bars: null, window: null, profile: null, summary: `${dayArg || symbol}:分布没取到(信封没给结果)。` };
  }
  if (res.profile.status !== "ok" || !res.profile.details) {
    return { ...base, day: res.day || dayArg, unit: res.unit || "", available: false, reason: `分布没算出来(${res.profile.reason || failedNote(got.env) || "原因没给"})`, settled: res.settled === true, bars: num(res.bars), window: res.window ?? null, profile: res.profile, summary: `${res.day || dayArg} ${symbol}:分布没算出来(${res.profile.reason || "原因没给"})。` };
  }
  const day = res.day || dayArg;
  return {
    ...base, day, unit: res.unit || res.profile.unit || "",
    available: true, reason: null, settled: res.settled === true,
    bars: num(res.bars), window: res.window ?? null, profile: res.profile,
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
  if (!(TPO_PERIODS as readonly string[]).includes(period)) throw new ServiceError("bad_query", `period 只能是 ${TPO_PERIODS.join(" / ")}(腾讯分钟档)`);
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const refresh = query.refresh === "1";

  const cons: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: TPO_CACHE_MAX_AGE_MS };
  const args: Record<string, unknown> = { period };
  if (dayArg) args.day = dayArg;
  const got = await grab(ctx, { endpoint: "tpo_profile", symbol, args, consistency: cons }, signal);
  return reshape(got, symbol, dayArg, period, now);
}
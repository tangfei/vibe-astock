import { localClock } from "../../notify.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { klineBars } from "../abnormal.ts";
import { SCHEDULE_TZ } from "../schedule.ts";
import { validDate } from "../shortline/history.ts";
import { extraOf, grab, okOf, whyOf } from "./envelope.ts";

const SAMPLE_NAMES: Readonly<Record<string, string>> = {
  "000001.SZ": "平安银行",
  "000333.SZ": "美的集团",
  "000651.SZ": "格力电器",
  "002594.SZ": "比亚迪",
  "300750.SZ": "宁德时代",
  "600036.SH": "招商银行",
  "600519.SH": "贵州茅台",
  "600900.SH": "长江电力",
  "601318.SH": "中国平安",
  "601398.SH": "工商银行",
};
const SAMPLE = Object.keys(SAMPLE_NAMES);
const LOOKBACK = 20;
const FORWARD = 5;
const MIN_SAMPLE = 6;

type Factor = "momentum" | "volatility";
type Bars = Record<string, Record<string, number>>;
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

function ranks(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => (sorted.indexOf(v) + sorted.lastIndexOf(v)) / 2);
}

export function rankCorrelation(x: number[], y: number[]): number | null {
  const a = ranks(x), b = ranks(y);
  const ac = mean(a), bc = mean(b);
  const numerator = a.reduce((sum, v, i) => sum + (v - ac) * (b[i]! - bc), 0);
  const denom = Math.sqrt(a.reduce((sum, v) => sum + (v - ac) ** 2, 0) * b.reduce((sum, v) => sum + (v - bc) ** 2, 0));
  return denom > 0 ? numerator / denom : null;
}

export function evaluateFactor(codes: readonly string[], days: string[], bars: Bars, factor: Factor) {
  const start = days[0]!, signalDay = days[LOOKBACK]!, entry = days[LOOKBACK + 1]!, exit = days[LOOKBACK + 1 + FORWARD]!;
  const rows = codes.flatMap((code) => {
    const values = days.map((day) => bars[code]?.[day]);
    if (!values.every((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)) return [];
    const returns = values.slice(1, LOOKBACK + 1).map((v, i) => v / values[i]! - 1);
    const avg = mean(returns);
    const value = factor === "momentum" ? values[LOOKBACK]! / values[0]! - 1 : Math.sqrt(mean(returns.map((v) => (v - avg) ** 2)));
    return [{ code, value_pct: value * 100, return_pct: (values.at(-1)! / values[LOOKBACK + 1]! - 1) * 100 }];
  }).sort((a, b) => b.value_pct - a.value_pct || a.code.localeCompare(b.code));
  const n = Math.floor(rows.length / 3);
  const enough = rows.length >= MIN_SAMPLE;
  const distinctlyGrouped = enough && rows[n - 1]!.value_pct > rows[n]!.value_pct && rows.at(-n - 1)!.value_pct > rows.at(-n)!.value_pct;
  return {
    factor, start, signal_day: signalDay, entry, exit, requested: codes.length, rows,
    excluded: codes.filter((code) => !rows.some((row) => row.code === code)),
    rank_ic: enough ? rankCorrelation(rows.map((r) => r.value_pct), rows.map((r) => r.return_pct)) : null,
    high_return_pct: distinctlyGrouped ? mean(rows.slice(0, n).map((r) => r.return_pct)) : null,
    low_return_pct: distinctlyGrouped ? mean(rows.slice(-n).map((r) => r.return_pct)) : null,
    group_size: distinctlyGrouped ? n : 0,
  };
}

export async function quantFactors(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()) {
  const factor = query.factor ?? "momentum";
  if (factor !== "momentum" && factor !== "volatility") throw new ServiceError("bad_query", "请选择动量或波动率");
  const { day: today, hm } = localClock(now, SCHEDULE_TZ);
  const until = query.date ?? today;
  if (!validDate(until) || until > today) throw new ServiceError("bad_query", "截止日期必须是今天或更早的有效日期");
  const calendar = await grab(ctx, { endpoint: "tx_kline", symbol: "sh000002", args: { count: 100 }, consistency: { mode: "prefer_cache", max_age_ms: 300_000 } }, signal);
  const need = LOOKBACK + 2 + FORWARD;
  const days = okOf(calendar)
    ? [...new Set(klineBars(ctx, calendar.env, calendar.out_dir).map((b) => b.date))].filter((d) => d <= until && (d < today || hm >= "17:00")).sort().slice(-need)
    : [];
  if (days.length < need) return { result: null, reason: "交易日序列不足，请选择近期开市日期再试。" };
  const got = await grab(ctx, { endpoint: "cn_fuyao_daily_batch", args: { codes: SAMPLE, start: days[0], end: days.at(-1) }, consistency: { mode: "prefer_cache", max_age_ms: 21_600_000 } }, signal);
  if (!okOf(got)) return { result: null, reason: whyOf(got) };
  const bars = extraOf<Bars>(got.env, "bars") ?? {};
  const result = evaluateFactor(SAMPLE, days, bars, factor);
  const rows = result.rows.map((row) => ({ ...row, name: SAMPLE_NAMES[row.code] }));
  return { result: { ...result, rows }, reason: null };
}

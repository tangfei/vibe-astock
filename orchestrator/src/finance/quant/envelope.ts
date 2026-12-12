/**
 * 量化研究视图层共用的信封读法:读函数(evidenceOf / extraOf / num / numAt / textAt)直接从
 * shortline/sector_heat.ts 导出 —— 同一套信封形状、同一套读法,不写第二份。
 * 这里补 quant/ 自己要的三样:
 *   ① 带 period 的证据读取(ETF 份额端点的"数据日"在证据的 period 上,不在 extra 里);
 *   ② 一次取数结果的「取到了没 / 为什么没取到」(缺口与 reason 都走这里,不填 0);
 *   ③ 分位:语义与 history.ts 的 percentile 一致(小于等于它的比例),门槛 60 天 —— 小样本分位是误导。
 */
import type { Consistency } from "../../snapshot.ts";
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { failedNote } from "../schedule.ts";
import { noteOf, percentile } from "../shortline/history.ts";
import { extraOf, num, numAt, type Envelope } from "../shortline/sector_heat.ts";

export { extraOf, num, numAt };
export type { Envelope };

/** 带 period / as_of 的证据(比 sector_heat 的 Evidence 多两个字段,读法函数照用) */
export interface QEv { field?: unknown; value?: unknown; unit?: unknown; period?: unknown; as_of?: unknown; record_key?: unknown; note?: unknown }
export function evsOf(env: Envelope | null): QEv[] {
  return env && Array.isArray(env.evidence) ? (env.evidence as QEv[]) : [];
}
/** field + record_key 命中那条证据的 period(key 不给 = 只认 record_key 为空的);没有给 null,不编日期 */
export function periodAt(evs: QEv[], field: string, key?: string): string | null {
  for (const e of evs) {
    if (e.field !== field) continue;
    if (key === undefined ? e.record_key != null : e.record_key !== key) continue;
    if (typeof e.period === "string" && e.period) return e.period;
  }
  return null;
}

/** 一次取数的结果:env null = 调用本身失败(err 是原错误,note 是短原因);out_dir / fetched_at 供 K 线 raw 文件与时效声明用 */
export interface Got { env: Envelope | null; err: Error | null; note: string; out_dir: string; fetched_at: string | null; cached: boolean }
export async function grab(
  ctx: ServiceContext,
  req: { endpoint: string; symbol?: string; args?: Record<string, unknown>; consistency?: Consistency },
  signal: AbortSignal,
): Promise<Got> {
  try {
    const r = await fetchEndpoint(ctx, { ...req, signal });
    return { env: r.envelope as Envelope, err: null, note: "", out_dir: r.out_dir, fetched_at: r.fetched_at, cached: r.cached };
  } catch (e) {
    if (signal.aborted) throw e;
    return { env: null, err: e instanceof Error ? e : new Error(String(e)), note: noteOf(e), out_dir: "", fetched_at: null, cached: false };
  }
}
/** 取到了 = 调用没抛 且 信封自己没说 failed(取数器可以正常退出却在信封里报 failed) */
export const okOf = (g: Got): boolean => g.env !== null && g.env.status !== "failed";
/** 为什么没取到:调用错误 → 信封的 reason / degraded → 兜底措辞;缺口与 reason 都走这里 */
export const whyOf = (g: Got): string => g.note || (g.env ? failedNote(g.env) || "源没给原因" : "没取到");
/** 「只读缓存但当时没缓存过」—— 分位的历史累计跳过这种日子,不算失败 */
export const isNoSnapshot = (e: Error | null): boolean => e instanceof ServiceError && e.code === "no_snapshot";

/** 分位的最小样本天数:少于 60 天不给分位(语义与 history.ts 的 percentile 一致:小于等于它的比例) */
export const QUANT_MIN_SAMPLES = 60;
/** 同一套分位语义,只把最小样本抬到 60 天 —— 实现就是 history.ts 的 percentile,不写第二份 */
export function quantPercentile(value: number | null, hist: (number | null)[], min = QUANT_MIN_SAMPLES): number | null {
  return percentile(value, hist, min);
}
/** 样本不足的说明(钉死的措辞):分位历史从上线日起按取数快照逐日累计 */
export const sampleNote = (n: number, min = QUANT_MIN_SAMPLES): string | null =>
  n < min ? `样本不足(N=${n}):分位从上线日按快照累计` : null;
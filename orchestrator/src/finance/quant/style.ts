/**
 * 量化研究 · 风格检测:风格池(中证500 / 中证1000 / 国证2000)对基准沪深300 的窗口收益与超额 —— 全是历史价格事实。
 * 读数全部由 quant_style_snapshot 计算型端点算(腾讯指数日 K + calc.style.style_returns,公共交易日对齐,
 * 契约见 calc/SPEC.md §2f),视图层只读信封的 extra.result、规范化成三层钉死的 StyleResult,
 * 不自己算收益、不新增取数端点、不写盘(views.ts 🔴 run 永不写盘)。
 * 口径:超额(百分点)= 风格窗口收益 − 基准同窗口收益;对齐公共日不够的窗口如实留空 + 原因,不硬算、不显示成 0;
 * 单个风格取不到只写那一行,基准没取到端点整页报没取到(没有基准算不出超额)。
 * 指数日 K 只有价格维度:成交额 / 换手率的风格口径是缺口,不造数。窗口收益与超额是历史价格事实、事后事实,
 * 不是信号、不写成买卖建议或择时(web 量化研究 · 风格检测页统一渲染)。
 */
import { localClock } from "../../notify.ts";
import type { Consistency } from "../../snapshot.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ } from "../schedule.ts";
import { extraOf, grab, okOf, whyOf } from "./envelope.ts";

// ── 三层钉死的视图结果接口(orchestrator 实现、web viewTypes.ts 照抄、整合层核对一致)──
export interface StyleWindowRead {
  /** 窗口(交易日);ret_pct 窗口收益 %、spread_pp 超额(百分点),没算出来都是 null + note 说明 */
  window: number; ret_pct: number | null; spread_pp: number | null; note: string | null;
}
export interface StyleRow {
  code: string; name: string; available: boolean; reason: string | null;
  /** 对齐后最后一个公共交易日;没对齐上 = null */
  as_of: string | null;
  windows: StyleWindowRead[];
}
export interface StyleResult {
  date: string; available: boolean; reason: string | null;
  benchmark: { code: string; name: string };
  windows: number[]; common_days: number; settled: boolean;
  rows: StyleRow[];
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}

/** 基准与窗口:与取数层 quant_style_snapshot 的预注册同一套(改参数 = 改版本号,旧快照不回写) */
export const STYLE_BENCHMARK = { code: "sh000300", name: "沪深300" } as const;
export const STYLE_WINDOWS: readonly number[] = [20, 60, 120];

export const STYLE_SOURCE = "腾讯指数日 K(tx_kline 同款源)+ calc.style.style_returns(quant_style_snapshot 计算型端点);超额 = 风格窗口收益 − 基准同窗口收益(百分点)";
/** 面板头那句钉死的话:与 web StyleTab.tsx 的 STYLE_NOT_SIGNAL 同一口径(测试对着查) */
export const STYLE_NOTE = "风格窗口收益与超额是历史价格事实,不是信号:超额 = 风格窗口收益 − 基准同窗口收益(百分点);窗口收益是事后事实,对齐公共日不够的窗口如实留空;不写成买卖建议或择时";
export const STYLE_TIMELINESS = "腾讯指数日 K,一个交易日收盘后一套;settled = 基准末根交易日在今天之前 —— 盘中末根数字还会变;页面默认读缓存,refresh=1 现取。";

/** 固定缺口清单:每一条都是「这页现在看不见什么、为什么、拿什么替代」,不是占位 */
export const STYLE_GAPS: readonly string[] = [
  "指数日 K 只有价格维度:成交额 / 换手率的风格口径是缺口,不造数",
  "池是指数代理(中证500 / 中证1000 / 国证2000),不是持仓归属",
  "对齐公共日不够的窗口如实留空 + 原因(不硬算、不显示成 0)",
];

interface RawWindow { window?: unknown; ret_pct?: unknown; spread_pp?: unknown; note?: unknown }
interface RawRow { code?: unknown; name?: unknown; available?: unknown; reason?: unknown; as_of?: unknown; windows?: unknown }

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** 规范化信封的 extra.result:版本错配 / 缺字段时照实写「没算出来」,不造数 */
function rowsOf(res: Record<string, unknown> | null): StyleRow[] {
  const pool = res && Array.isArray(res.pool) ? res.pool : [];
  return pool.map((rr): StyleRow => {
    const row = (rr ?? {}) as RawRow;
    const wins = Array.isArray(row.windows) ? row.windows : [];
    return {
      code: strOrNull(row.code) ?? "",
      name: strOrNull(row.name) ?? "",
      available: row.available === true,
      reason: strOrNull(row.reason),
      as_of: strOrNull(row.as_of),
      windows: wins.map((wr): StyleWindowRead => {
        const w = (wr ?? {}) as RawWindow;
        return { window: numOrNull(w.window) ?? 0, ret_pct: numOrNull(w.ret_pct), spread_pp: numOrNull(w.spread_pp), note: strOrNull(w.note) };
      }),
    };
  }).filter((r) => r.code !== "");
}

/** 一句话摘要:算出几个风格 + 每行首窗超额;没算出的行照实点名没算出,不拿 0 冒充、不静默略过 */
function summarizeStyle(date: string, rows: StyleRow[], benchName: string, windows: number[]): string {
  const ok = rows.filter((r) => r.available);
  const head = `${date}:${ok.length}/${rows.length} 个风格算出窗口收益(基准 ${benchName},窗口 ${windows.join(" / ")} 交易日)`;
  if (!ok.length) return `${head};都没算出窗口收益(原因见各行 reason)。`;
  const parts = rows.map((r) => {
    const fw = r.windows[0];
    const wTxt = fw ? `${fw.window} 日` : "";
    if (!r.available) return `${r.name} ${wTxt}超额没算出`;
    if (!fw) return `${r.name} 窗口收益没算出`;
    return fw.spread_pp !== null
      ? `${r.name} ${wTxt}超额 ${fw.spread_pp > 0 ? "+" : ""}${fw.spread_pp} 个百分点`
      : `${r.name} ${wTxt}超额没算出`;
  });
  return `${head};${parts.join(";")}。`;
}

export async function quantStyle(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<StyleResult> {
  // 当下口径:端点预注册参数里没有 date(池 / 窗口 / K 线根数都是常量),发了 date 就是谎
  if ((query.date ?? "") !== "") throw new ServiceError("bad_query", "风格检测是当下口径,不发 date");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const refresh = query.refresh === "1";
  const today = localClock(now, SCHEDULE_TZ).day;
  const gaps: string[] = [...STYLE_GAPS];
  const cons: Consistency = refresh ? { mode: "fresh" } : { mode: "prefer_cache" };
  const got = await grab(ctx, { endpoint: "quant_style_snapshot", args: {}, consistency: cons }, signal);
  const base = {
    gaps, note: STYLE_NOTE, timeliness: STYLE_TIMELINESS, source: STYLE_SOURCE, generated_at: now.toISOString(),
  };

  if (!okOf(got)) {
    const why = whyOf(got);
    return {
      ...base, date: today, available: false, reason: `风格快照没取到(${why})`,
      benchmark: { ...STYLE_BENCHMARK }, windows: [...STYLE_WINDOWS], common_days: 0, settled: false, rows: [],
      summary: `${today}:风格快照没取到(${why})。`,
    };
  }

  const res = extraOf<Record<string, unknown>>(got.env, "result");
  const date = strOrNull(res?.date) ?? strOrNull(extraOf<string>(got.env, "date")) ?? today;
  const rb = res && typeof res.benchmark === "object" && res.benchmark !== null ? (res.benchmark as { code?: unknown; name?: unknown }) : {};
  const benchmark = { code: strOrNull(rb.code) ?? STYLE_BENCHMARK.code, name: strOrNull(rb.name) ?? STYLE_BENCHMARK.name };
  const windows = res && Array.isArray(res.windows) ? res.windows.map((w) => numOrNull(w)).filter((w): w is number => w !== null) : [...STYLE_WINDOWS];
  const rows = rowsOf(res);
  const okRows = rows.filter((r) => r.available);
  const commonDays = numOrNull(res?.common_days) ?? 0;
  const settled = res?.settled === true;

  const reason = res === null
    ? "信封里没 result(计算型端点的约定没对上)"
    : rows.length === 0
      ? "风格池一条行都没给"
      : okRows.length === 0
        ? `池里 ${rows.length} 个风格都没算出窗口收益(${rows.map((r) => r.reason).filter((x): x is string => x !== null).slice(0, 2).join(";") || "原因没给"})`
        : null;
  const summary = res === null
    ? `${date}:信封里没 result,风格收益没算出来。`
    : rows.length === 0
      ? `${date}:风格池一条行都没给,窗口收益没算出来。`
      : summarizeStyle(date, rows, benchmark.name, windows);

  return {
    ...base, date, available: reason === null, reason, benchmark, windows,
    common_days: commonDays, settled, rows, summary,
  };
}
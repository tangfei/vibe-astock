/**
 * 指数贡献点与失真:把指数的涨跌拆到个股头上,再看「指数是不是被权重股拉着走」。
 *
 *   ① index_weights(中证 / 国证官网月度收盘权重文件):成分与权重;全表在取数器落盘的 raw 文件里,
 *      信封证据只按权重列前 30 —— 读不到全表时退回前 30 并写缺口(同候选池的做法)。
 *   ② tx_quotes_batch:指数本身的实时行情(涨跌幅),和成分股的实时行情(每批 50 只,同候选池)。
 *   贡献点 = 成分权重 × 当日涨跌幅(百分点)。权重是月度收盘口径、行情是实时的,贡献点是**近似分解**,口径里写明。
 *   失真 = 指数涨跌幅 − 成分等权平均涨跌幅:差得远说明涨跌集中在权重股(或权重股拖住指数),
 *   配合涨 / 跌 / 平家数一起读。全部按已发生的读数算,不是预测、不是推荐。
 *
 * 🔴 这一页是**当下 / 收盘口径**的读数:不认复盘日期(查询里带 date 也忽略),时效在结果里声明。
 * 只读,不写盘;贡献榜是涨跌的分解,不构成排序推荐。
 */
import { fetchEndpoint, ServiceError, type ServiceContext } from "../service.ts";
import { INDEX_UNIVERSES, QUOTE_CHUNK, quoteRows, readRawDoc } from "./candidates.ts";
import { failedNote, pool, quoteCodeOf, rowsOf } from "./schedule.ts";

/** 贡献榜两头各列几只 */
export const CONTRIB_TOP = 10;
/** 指数与等权相差这么多百分点以内,读作「大体同步」 */
export const GAP_SYNC_PP = 0.3;

/** 腾讯的指数代码(端点默认代码表里核验过前缀写法);中证2000 暂无核验过的代码,不进支持列表 */
const QUOTE_CODE: Record<string, string> = {
  hs300: "sh000300", sz50: "sh000016", kc50: "sh000688", zz500: "sh000905",
  zz1000: "sh000852", a500: "sh000510", cyb: "sz399006",
};

export interface ContribIndexDef { id: string; label: string; code: string; provider: string; quote_code: string }

/**
 * 资金流向 tab 加的三个分板块指数:只进指数贡献(CONTRIB_INDEXES),**不进 candidates.ts 的 INDEX_UNIVERSES**
 * —— 候选池用 cons 成分文件,000001cons / 899050cons 本波没探针,候选池不动。
 * 🔴 腾讯裸码 000001 会路由成 sz000001 平安银行(SH_INDEX 白名单不含 000001),quote_code 必须显式带交易所前缀;
 * 北证50 成分是 920xxx(腾讯 bj 前缀),行情没逐一验证过 —— 真取不到时走现有的 missing_quotes / gaps 诚实写出。
 */
export const CONTRIB_EXTRA: ContribIndexDef[] = [
  { id: "shcomp", label: "上证综指", code: "000001", provider: "csi", quote_code: "sh000001" },
  { id: "szcomp", label: "深证成指", code: "399001", provider: "cni", quote_code: "sz399001" },
  { id: "bj50", label: "北证50", code: "899050", provider: "csi", quote_code: "bj899050" },
];

export const CONTRIB_INDEXES: ContribIndexDef[] = [
  ...INDEX_UNIVERSES
    .filter((u) => QUOTE_CODE[u.id])
    .map((u) => ({ id: u.id, label: u.label, code: u.code, provider: u.provider, quote_code: QUOTE_CODE[u.id]! })),
  ...CONTRIB_EXTRA,
];

export const INDEX_CONTRIB_SOURCE = "中证 / 国证官网权重文件(index_weights)+ 腾讯批量行情(tx_quotes_batch:指数与成分实时快照)";
export const INDEX_CONTRIB_NOTE =
  "贡献点 = 成分权重 × 当日涨跌幅(单位:百分点),用来把指数涨跌拆到个股。" +
  "权重是官网月度收盘口径文件(见 weight_as_of),不是实时权重,贡献点是近似分解;权重合计不一定等于 100%(文件舍入、停牌与新股)。" +
  "失真 = 指数涨跌幅 − 成分等权平均涨跌幅:差得远说明涨跌集中在权重股,或权重股拖住了指数。" +
  "贡献榜是已发生涨跌的分解,不是排序推荐。" +
  "权重文件按指数来自中证 / 国证官网月度文件;大指数(上证综指 2000+ 成分)一次刷新要跑几十批行情,页面会显示进行中。";
export const INDEX_CONTRIB_TIMELINESS =
  "指数与成分行情是腾讯实时快照:盘中为此刻(腾讯行情自带秒级到分钟级延迟),收盘后为收盘口径;端点自带 5 分钟缓存,refresh=1 强制现取。" +
  "权重文件按天缓存(内容每月调整才变)。这一页是当下 / 收盘口径的读数,不随复盘日期变。" +
  "权重文件按指数来自中证 / 国证官网月度文件;大指数(上证综指 2000+ 成分)一次刷新要跑几十批行情,页面会显示进行中。";

export interface ContribRow {
  symbol: string; name: string;
  /** 权重文件里的权重(%) */
  weight_pct: number | null;
  /** 当日涨跌幅(%);没取到行情或停牌无报价是 null */
  change_pct: number | null;
  /** 贡献点 = weight_pct / 100 × change_pct(百分点);两者缺一头就是 null */
  contrib_pp: number | null;
  halted: boolean;
}
export interface IndexContribResult {
  index: { id: string; label: string; code: string; provider: string; quote_code: string };
  /** 全部可选指数(由 CONTRIB_INDEXES 派生,驱动前端选择器;页面不自编一份) */
  indexes: { id: string; label: string }[];
  available: boolean;
  reason: string | null;
  weight_as_of: string | null; weight_count: number | null; weight_full: boolean; weight_sum: number | null;
  index_change_pct: number | null; index_price: number | null; quote_time: string | null;
  /** 算出贡献点的只数 / 没取到行情的只数 / 停牌的只数 */
  counted: number; missing_quotes: number; halted: number;
  /** 有行情的成分里涨 / 跌 / 平的家数 */
  up: number | null; down: number | null; flat: number | null;
  equal_avg: number | null; equal_median: number | null;
  sum_contrib_pp: number | null; counted_weight: number | null;
  /** 前五大的贡献绝对值占全部贡献绝对值的比例(越高越集中在头部) */
  top5_share: number | null;
  top: ContribRow[]; bottom: ContribRow[];
  distortion: { gap_pp: number | null; reading: string } | null;
  summary: string; note: string; timeliness: string;
  generated_at: string; gaps: string[]; source: string;
}

// ── 信封读取 ──
interface Evidence { field?: unknown; value?: unknown; record_key?: unknown; note?: unknown; period?: unknown; raw_ref?: unknown }
interface Envelope { status?: unknown; evidence?: unknown; extra?: unknown; reason?: unknown }
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: number, d: number) => Number(v.toFixed(d));
const tidy = (s: string) => s.replace(/[\s　]+/g, "");
const pctTxt = (v: number | null) => (v === null ? "没取到" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
const ppTxt = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}`);

function evidenceOf(env: Envelope | null): Evidence[] {
  return env && Array.isArray(env.evidence) ? (env.evidence as Evidence[]) : [];
}

export interface WeightRow { symbol: string; name: string; weight_pct: number }
/** 权重文件:先读取数器落盘的全表,读不到再退回信封里的前几只(证据按权重降序) */
function weightsOf(env: Envelope | null, outDir: string, ctx: Pick<ServiceContext, "dataRoot">): { rows: WeightRow[]; as_of: string | null; count: number | null; full: boolean } {
  const evs = evidenceOf(env);
  const count = evs.find((e) => e.field === "index_member_count");
  const total = num(count?.value);
  const as_of = typeof count?.period === "string" && count.period ? count.period : null;
  const doc = readRawDoc(ctx, outDir, typeof count?.raw_ref === "string" ? count.raw_ref : "");
  const rows: WeightRow[] = [];
  if (doc && Array.isArray((doc as { rows?: unknown }).rows)) {
    for (const r of (doc as { rows: Record<string, unknown>[] }).rows) {
      const symbol = /^\d{6}$/.test(String(r.code ?? "")) ? String(r.code) : "";
      const w = num(r.weight_percent);
      if (symbol && w !== null) rows.push({ symbol, name: tidy(String(r.name ?? "")), weight_pct: w });
    }
  }
  if (rows.length) return { rows, as_of, count: total, full: true };
  for (const e of evs) {
    if (e.field !== "index_weight" || typeof e.record_key !== "string") continue;
    const i = e.record_key.indexOf(":");
    const symbol = i >= 0 ? e.record_key.slice(i + 1) : e.record_key;
    const w = num(e.value);
    if (/^\d{6}$/.test(symbol) && w !== null) {
      rows.push({ symbol, name: tidy(String(typeof e.note === "string" ? e.note.split(";")[0]! : "")), weight_pct: w });
    }
  }
  return { rows, as_of, count: total, full: false };
}

/** 指数行情:腾讯批量信封里按代码找那一行 */
function indexQuoteOf(env: Envelope | null, quoteCode: string): { change_pct: number | null; price: number | null; quote_time: string | null } {
  for (const r of rowsOf(env)) {
    if (r.key !== quoteCode) continue;
    const qt = r.f.quote_time?.value;
    return { change_pct: num(r.f.change_pct?.value), price: num(r.f.price?.value), quote_time: typeof qt === "string" && qt ? qt : null };
  }
  return { change_pct: null, price: null, quote_time: null };
}

// ── 贡献分解(纯函数) ──
/**
 * 权重表 × 行情表 → 每只的贡献点与整份统计。
 * 单位是权重表的行(成分名单以权重文件为准);没取到行情的记 missing_quotes,停牌无报价的 change 是 null。
 */
export function contributions(
  weights: WeightRow[],
  quotes: Map<string, { name: string; change_pct: number | null; halted: boolean }>,
): {
  rows: ContribRow[]; counted: number; missing_quotes: number; halted: number;
  up: number | null; down: number | null; flat: number | null;
  equal_avg: number | null; equal_median: number | null;
  sum_contrib_pp: number | null; counted_weight: number | null; weight_sum: number; top5_share: number | null;
  top: ContribRow[]; bottom: ContribRow[];
} {
  const rows: ContribRow[] = weights.map((w) => {
    const q = quotes.get(w.symbol);
    const change = q?.change_pct ?? null;
    return {
      symbol: w.symbol, name: q?.name || w.name, weight_pct: w.weight_pct,
      change_pct: change, contrib_pp: change === null ? null : round((w.weight_pct / 100) * change, 4),
      halted: q?.halted ?? false,
    };
  });
  const changes = rows.filter((r) => r.change_pct !== null).map((r) => r.change_pct!);
  const up = changes.length ? changes.filter((c) => c > 0).length : null;
  const down = changes.length ? changes.filter((c) => c < 0).length : null;
  const flat = changes.length ? changes.length - up! - down! : null;
  const sorted = [...changes].sort((a, b) => a - b);
  const equal_avg = changes.length ? round(changes.reduce((a, b) => a + b, 0) / changes.length, 4) : null;
  const equal_median = sorted.length
    ? sorted.length % 2 ? sorted[(sorted.length - 1) / 2]! : round((sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2, 4)
    : null;
  const contribs = rows.filter((r) => r.contrib_pp !== null);
  const sum_contrib_pp = contribs.length ? round(contribs.reduce((a, r) => a + r.contrib_pp!, 0), 4) : null;
  const absSum = contribs.reduce((a, r) => a + Math.abs(r.contrib_pp!), 0);
  const byContrib = [...contribs].sort((a, b) => b.contrib_pp! - a.contrib_pp! || a.symbol.localeCompare(b.symbol));
  const top5abs = byContrib.slice(0, 5).reduce((a, r) => a + Math.abs(r.contrib_pp!), 0);
  return {
    rows,
    counted: contribs.length,
    missing_quotes: rows.filter((r) => !quotes.has(r.symbol)).length,
    halted: rows.filter((r) => r.halted).length,
    up, down, flat, equal_avg, equal_median,
    sum_contrib_pp,
    counted_weight: contribs.length ? round(contribs.reduce((a, r) => a + (r.weight_pct ?? 0), 0), 4) : null,
    weight_sum: round(weights.reduce((a, w) => a + w.weight_pct, 0), 4),
    top5_share: absSum > 0 ? round(top5abs / absSum, 4) : null,
    top: byContrib.slice(0, CONTRIB_TOP),
    bottom: [...byContrib].reverse().slice(0, CONTRIB_TOP),
  };
}

/** 失真读数:指数与等权平均差多少、涨跌集中在谁头上 —— 全是已发生的数,不下判断 */
function distortionReading(idxLabel: string, indexChange: number, avg: number, st: ReturnType<typeof contributions>): { gap_pp: number | null; reading: string } {
  const gap = round(indexChange - avg, 2);
  const top5sum = round(st.top.slice(0, 5).reduce((a, r) => a + (r.contrib_pp ?? 0), 0), 2);
  const breadth = st.counted ? `;有行情的 ${st.counted} 只里上涨 ${st.up ?? "—"} · 下跌 ${st.down ?? "—"} · 平盘 ${st.flat ?? "—"}` : "";
  const head = `${idxLabel} ${pctTxt(indexChange)},成分等权平均 ${pctTxt(avg)},指数比等权${gap >= 0 ? "高" : "低"} ${Math.abs(gap).toFixed(2)} 个百分点`;
  const tail =
    Math.abs(gap) < GAP_SYNC_PP ? "—— 指数与等权大体同步,涨跌比较铺开"
      : gap > 0 ? `—— 涨幅集中在权重股(前五大贡献合计 ${ppTxt(top5sum)} 个百分点)`
        : `—— 权重股拖住了指数,小票相对更强(前五大贡献合计 ${ppTxt(top5sum)} 个百分点)`;
  return { gap_pp: gap, reading: head + tail + breadth };
}

function summarize(idxLabel: string, indexChange: number | null, st: ReturnType<typeof contributions>, gaps: string[]): string {
  const bits = [`${idxLabel} ${pctTxt(indexChange)}:`];
  if (st.counted) {
    bits.push(`贡献分解覆盖 ${st.counted}/${st.rows.length} 只,合计 ${ppTxt(st.sum_contrib_pp)} 个百分点`);
    const t = st.top[0];
    if (t) bits.push(`最大贡献 ${t.name} ${ppTxt(t.contrib_pp)} 个百分点(权重 ${t.weight_pct}%,当日 ${pctTxt(t.change_pct)})`);
    if (st.equal_avg !== null) bits.push(`等权平均 ${pctTxt(st.equal_avg)}`);
    bits.push(`上涨 ${st.up ?? "—"} · 下跌 ${st.down ?? "—"} · 平盘 ${st.flat ?? "—"}`);
  } else {
    bits.push("一只贡献点都没算出来(权重或行情没取到)");
  }
  if (gaps.length) bits.push(`缺口 ${gaps.length} 项(见缺口清单)`);
  return bits.join(",");
}

export async function indexContrib(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<IndexContribResult> {
  const uid = query.index ?? "hs300";
  const idx = CONTRIB_INDEXES.find((u) => u.id === uid);
  if (!idx) throw new ServiceError("bad_query", `没有这个指数:${uid.slice(0, 20)};支持 ${CONTRIB_INDEXES.map((u) => `${u.label}(${u.id})`).join("、")}`);
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const refresh = query.refresh === "1";
  const gaps: string[] = [];
  const fresh = refresh ? ({ mode: "fresh" } as const) : undefined;
  const why = (e: unknown) => (e instanceof Error ? e.message.slice(0, 80) : String(e).slice(0, 80));

  // ── 权重文件(月度收盘口径;端点自带一天缓存,refresh 也不重取文件,同候选池) ──
  let wRows: WeightRow[] = [];
  let wAsOf: string | null = null;
  let wCount: number | null = null;
  let wFull = false;
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "index_weights", symbol: idx.code, args: { provider: idx.provider }, signal });
    const env = r.envelope as Envelope;
    if (!env || env.status === "failed") gaps.push(`${idx.label}的权重文件没取到(${failedNote(env) || "源没给原因"})`);
    else {
      const got = weightsOf(env, r.out_dir, ctx);
      wRows = got.rows; wAsOf = got.as_of; wCount = got.count; wFull = got.full;
      if (!got.rows.length) gaps.push(`${idx.label}的权重文件里一条权重都没读到`);
      else if (!got.full) gaps.push(`权重全表没读到,只用了证据里的前 ${got.rows.length} 只`);
    }
  } catch (e) {
    if (signal.aborted) throw e;
    gaps.push(`${idx.label}的权重文件没取到(${why(e)})`);
  }

  // ── 指数行情 ──
  let idxChange: number | null = null;
  let idxPrice: number | null = null;
  let quoteTime: string | null = null;
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: [idx.quote_code] }, ...(fresh ? { consistency: fresh } : {}), signal });
    const env = r.envelope as Envelope;
    if (!env || env.status === "failed") gaps.push(`${idx.label}的指数行情没取到(${failedNote(env) || "源没给原因"})`);
    else {
      const q = indexQuoteOf(env, idx.quote_code);
      idxChange = q.change_pct; idxPrice = q.price; quoteTime = q.quote_time;
      if (idxChange === null) gaps.push(`${idx.label}指数行情里没读到涨跌幅(代码 ${idx.quote_code})`);
    }
  } catch (e) {
    if (signal.aborted) throw e;
    gaps.push(`${idx.label}的指数行情没取到(${why(e)})`);
  }

  // ── 成分行情(每批 50 只,同候选池;一批失败不影响别的批) ──
  const quotes = new Map<string, { name: string; change_pct: number | null; halted: boolean }>();
  const failed: string[] = [];
  const reasons = new Set<string>();
  const chunks: WeightRow[][] = [];
  for (let i = 0; i < wRows.length; i += QUOTE_CHUNK) chunks.push(wRows.slice(i, i + QUOTE_CHUNK));
  await pool(chunks, 4, async (chunk) => {
    let env: Envelope | undefined;
    try {
      const r = await fetchEndpoint(ctx, { endpoint: "tx_quotes_batch", args: { codes: chunk.map((m) => quoteCodeOf(m.symbol)) }, ...(fresh ? { consistency: fresh } : {}), signal });
      env = r.envelope as Envelope;
    } catch (e) {
      if (signal.aborted) throw e;
      env = { status: "failed", reason: why(e) };
    }
    if (!env || env.status === "failed") {
      failed.push(...chunk.map((m) => m.symbol));
      const n = failedNote(env);
      if (n) reasons.add(n);
      return;
    }
    for (const [sym, q] of quoteRows(env)) quotes.set(sym, { name: q.name, change_pct: num(q.fields.change_pct), halted: q.halted });
  });
  if (failed.length) gaps.push(`腾讯行情没取到 ${failed.length} 只成分${reasons.size ? `(${[...reasons].join(";")})` : ""}`);
  const failedSet = new Set(failed);
  const noRow = wRows.filter((m) => !quotes.has(m.symbol) && !failedSet.has(m.symbol));
  if (noRow.length) gaps.push(`腾讯行情没有返回 ${noRow.length} 只:${noRow.slice(0, 8).map((m) => m.symbol).join("、")}${noRow.length > 8 ? " 等" : ""}`);

  const st = contributions(wRows, quotes);
  const distortion = idxChange !== null && st.equal_avg !== null ? distortionReading(idx.label, idxChange, st.equal_avg, st) : null;
  const available = st.counted > 0;
  return {
    index: { id: idx.id, label: idx.label, code: idx.code, provider: idx.provider, quote_code: idx.quote_code },
    indexes: CONTRIB_INDEXES.map((u) => ({ id: u.id, label: u.label })),
    available,
    reason: available ? null : gaps.length ? `贡献点一只都没算出来(权重或行情缺口 ${gaps.length} 项)` : "权重文件是空的,也没有行情可拆",
    weight_as_of: wAsOf, weight_count: wCount, weight_full: wFull, weight_sum: wRows.length ? st.weight_sum : null,
    index_change_pct: idxChange, index_price: idxPrice, quote_time: quoteTime,
    counted: st.counted, missing_quotes: st.missing_quotes, halted: st.halted,
    up: st.up, down: st.down, flat: st.flat, equal_avg: st.equal_avg, equal_median: st.equal_median,
    sum_contrib_pp: st.sum_contrib_pp, counted_weight: st.counted_weight, top5_share: st.top5_share,
    top: st.top, bottom: st.bottom, distortion,
    summary: summarize(idx.label, idxChange, st, gaps),
    note: INDEX_CONTRIB_NOTE, timeliness: INDEX_CONTRIB_TIMELINESS,
    generated_at: now.toISOString(), gaps, source: INDEX_CONTRIB_SOURCE,
  };
}
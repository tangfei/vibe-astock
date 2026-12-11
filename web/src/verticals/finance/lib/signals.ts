/**
 * 产业信号三个温度计小栏目的信封解析：台系月营收（tw_monthly_revenue）、
 * 大宗原材料（cn_commodity_futures）、DRAM 现货（dram_spot_thermo）。
 *
 * 取数层是长表：backend.ts 的 rows() 按 record_key 透视成「一行一个对象」，这里只做取数。
 * 三个端点的 note 形状各不相同（台系带 name=/period=/mom_seq_pct= 头，大宗 / DRAM 是
 * 「资料期 …（距今 N 天，序列 N 点 …）」自由文本），各用专用正则，不套 noteKV 白名单。
 *
 * 🔴 口径：取不到的数字一律 null（num()），不显示成 0；护栏（extra.guard）原样透传给
 *    页面「怎么读」区，不改写、不省略；失败原因（extra.errors / degraded / reason）照实上屏。
 */
import { type Envelope, num, rows, str } from "./backend.ts";

/** 三个小栏目共用的信封头信息：状态、partial / failed 的原因、护栏、逐项失败、取数时间 */
export interface ThermoMeta {
  /** ok / partial / failed —— partial 是「拿到一部分」，不是失败 */
  status: string;
  /** partial 的原因（后端把取数层的 degraded 放进 extra；顶层也兜一处） */
  degraded: string | null;
  /** failed 的原因 */
  reason: string | null;
  /** 怎么读护栏（extra.guard，页面原文展示） */
  guard: string;
  /** 逐项抓取失败原因（extra.errors，如 DRAM 的 "DDR5: TimeoutError…"） */
  errors: string[];
  fetchedAt: string;
}

function textAt(x: unknown): string | null {
  return typeof x === "string" && x.trim() ? x.trim() : null;
}

function strList(v: unknown): string[] {
  return (Array.isArray(v) ? v : []).map(textAt).filter((s): s is string => s !== null);
}

/**
 * 失败原因两种形状都折成一行:字符串(大宗 / DRAM 的 "DDR5: TimeoutError…")原样;
 * 对象取 .error 拼上标识 —— 台系的 {ticker, error}(哪家失败)与取数层 record_error 写的
 * {source, endpoint, error, at}(哪个端点失败)。只认字符串会把这两类整批静默丢掉。
 */
function errText(x: unknown): string | null {
  const s = textAt(x);
  if (s) return s;
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const msg = textAt(o.error);
  if (!msg) return null;
  const key = textAt(o.ticker) ?? textAt(o.endpoint);
  return key ? `${key}: ${msg}` : msg;
}

function errList(v: unknown): string[] {
  return (Array.isArray(v) ? v : []).map(errText).filter((s): s is string => s !== null);
}

function numAt(x: unknown): number | null {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

function numOrNull(s: string): number | null {
  const n = Number(s);
  return s.trim() !== "" && Number.isFinite(n) ? n : null;
}

function metaOf(env: Envelope | undefined): ThermoMeta {
  const e = (env ?? {}) as Envelope & { degraded?: unknown; reason?: unknown };
  const ex = (e.extra ?? {}) as Record<string, unknown>;
  return {
    status: e.status ?? "",
    degraded: textAt(ex.degraded) ?? textAt(e.degraded),
    // 全灭态(reason / degraded 都没人写)的原因在顶层 errors[] —— record_error 写的对象,兜到最后一条兜底
    reason: textAt(ex.reason) ?? textAt(e.reason) ?? errList(e.errors)[0] ?? null,
    guard: textAt(ex.guard) ?? "",
    // errors 只读 extra:顶层 errors 已进 reason 兜底,再并进列表会让同一句在失败态上屏两遍(SpotView 两条链都用它)
    errors: errList(ex.errors),
    fetchedAt: e.fetched_at ?? "",
  };
}

/* ────────────────────────── 台系月营收 ────────────────────────── */

export interface TwCompany {
  /** 台股代码（2383 台光 / 6274 台燿 / 2368 金像电 / 3081 联亚） */
  ticker: string;
  /** 名字带括号说明、可能含分号（「台光电子·CCL(M8/M9;英伟达链 + AWS Trainium 独供)」） */
  name: string;
  /** 资料月 YYYY-MM（note 的 period=；月营收按月聚合） */
  period: string;
  revenue: number | null;
  unit: string;
  momPct: number | null;
  yoyPct: number | null;
  cumYoyPct: number | null;
  /** 近 4 个月环比（note 的 mom_seq_pct=[…]），时间序 */
  momSeq: number[];
  lagMonths: number | null;
  stale: boolean;
}

export interface TwDifferential {
  /** 一句话读法（台光环比 vs 金像电环比的差分归因） */
  reading: string;
  cclMomPct: number | null;
  pcbMomPct: number | null;
}

export interface TwRevenueData extends ThermoMeta {
  companies: TwCompany[];
  differential: TwDifferential | null;
  /** 缺了哪些读数（取数层写明，如某家缺环比） */
  missingMetrics: string[];
  staleTickers: string[];
}

// name 里可能有 ";" 与括号 —— 锚定 ";period=YYYY-MM;lag_months=…;stale=…" 取头，不盲切
const TW_HEAD = /name=(.*?);period=(\d{4}-\d{2});lag_months=(\d+);stale=(True|False)/;
const TW_SEQ = /mom_seq_pct=\[([^\]]*)\]/;

export function twRevenueFromEnvelope(env: Envelope | undefined): TwRevenueData {
  const out: TwRevenueData = { ...metaOf(env), companies: [], differential: null, missingMetrics: [], staleTickers: [] };
  const rs = rows(env);
  for (const r of rs) {
    if (!/^\d{4}$/.test(r.key)) continue; // 台股代码是 4 位；差分行的 record_key 是 2383x2368，单独处理
    const kv = TW_HEAD.exec(r.note);
    const rev = r.fields.tw_monthly_revenue;
    const seq = TW_SEQ.exec(r.note);
    out.companies.push({
      ticker: r.key,
      name: kv?.[1]?.trim() || r.key,
      period: kv?.[2] ?? "",
      revenue: num(rev),
      unit: rev?.unit ?? "",
      momPct: num(r.fields.tw_monthly_revenue_mom_pct),
      yoyPct: num(r.fields.tw_monthly_revenue_yoy_pct),
      cumYoyPct: num(r.fields.tw_monthly_revenue_cum_yoy_pct),
      momSeq: seq
        ? seq[1]!.split(",").map((s) => numOrNull(s.trim())).filter((n): n is number => n !== null)
        : [],
      lagMonths: kv?.[3] != null ? numOrNull(kv[3]) : null,
      stale: kv?.[4] === "True",
    });
    if (kv?.[4] === "True") out.staleTickers.push(r.key);
  }
  out.differential = twDifferentialOf(env, rs);
  out.missingMetrics = strList(env?.extra?.missing_metrics);
  return out;
}

/** 差分读数：优先 extra.differential（结构化）；取数层没给就从差分证据行（2383x2368）的 note 兜底 */
function twDifferentialOf(env: Envelope | undefined, rs: ReturnType<typeof rows>): TwDifferential | null {
  const d = env?.extra?.differential as Record<string, unknown> | undefined;
  if (d && textAt(d.reading)) {
    return {
      reading: d.reading as string,
      cclMomPct: numAt(d.ccl_2383_mom_pct),
      pcbMomPct: numAt(d.pcb_2368_mom_pct),
    };
  }
  const dr = rs.find((r) => r.key === "2383x2368");
  const reading = str(dr?.fields.tw_chain_differential);
  if (!reading) return null;
  const kv = /ccl_2383_mom_pct=([^;]+);pcb_2368_mom_pct=([^;]+)/.exec(dr!.note);
  return {
    reading,
    cclMomPct: kv ? numOrNull(kv[1]!.trim()) : null,
    pcbMomPct: kv ? numOrNull(kv[2]!.trim()) : null,
  };
}

/* ────────────────────────── 大宗原材料 / DRAM 现货（同一种卡片形状） ────────────────────────── */

export interface SpotItem {
  /** record_key：大宗 = 品种代码（CU0…），DRAM = 品类（DDR5 / DDR4 / NAND_TLC） */
  key: string;
  /** 大宗：品种名（沪铜）；DRAM：品类名 */
  name: string;
  /** 大宗：用途；DRAM：规格说明 */
  detail: string;
  /** DRAM 社区仓名（转录出处）；大宗为空串 */
  repo: string;
  price: number | null;
  unit: string;
  /** 资料期（最新交易日 / 报价日） */
  date: string;
  ageDays: number | null;
  points: number | null;
  spanFrom: string;
  spanTo: string;
  chg1: number | null;
  chg7: number | null;
  chg30: number | null;
  stale: boolean;
  droppedRows: number | null;
  /** 被跳过的窗口：人话说明（extra.skipped_windows[key]，如「约 7 日涨跌未生成…」） */
  skipped: string[];
}

export interface SpotData extends ThermoMeta {
  items: SpotItem[];
  staleKeys: string[];
  /** extra.source：sina_futures(akshare) / github-community(DRAMeXchange 转录) */
  source: string;
}

// 大宗 close note：「沪铜(CU0)连续合约收盘;用途:…;资料期 2026-12-10(距今 1 天,序列 120 点 2026-06-17..2026-12-10);读法:…」
const DATE_LINE = /资料期 (\d{4}-\d{2}-\d{2})[（(]距今 (\d+) 天[,，]?\s*序列 (\d+) 点 (\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/;
// DRAM close note：「NAND_TLC 现货均价(规格未在数据中标明(以社区仓 README 为准);社区仓 nlee756525);资料期 …」
const DRAM_HEAD = /现货均价\((.*?);社区仓 ([A-Za-z0-9_.\-]+)\)/;

type SpotShape = "commodity" | "dram";

function nameDetailOf(note: string, shape: SpotShape): { name: string; detail: string; repo: string } {
  if (shape === "commodity") {
    const m = /^([^;(（]+)[（(]([^)）]+)[）)]/.exec(note);
    const use = /用途:([^;；]+)/.exec(note);
    return { name: m?.[1]?.trim() ?? "", detail: use?.[1]?.trim() ?? "", repo: "" };
  }
  const m = DRAM_HEAD.exec(note);
  return { name: /^(\S+)/.exec(note)?.[1] ?? "", detail: m?.[1]?.trim() ?? "", repo: m?.[2] ?? "" };
}

function skippedTexts(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((w) => {
    const o = (w ?? {}) as Record<string, unknown>;
    const win = numAt(o.window_days) ?? "?";
    const basis = textAt(o.basis_date) ?? "?";
    const gap = numAt(o.actual_gap_days) ?? "?";
    return `约 ${win} 日涨跌未生成：最近可用基点 ${basis} 距今 ${gap} 天，超出窗口不配叫该周期`;
  });
}

function spotItemsOf(env: Envelope | undefined, closeField: string, chgPrefix: string, shape: SpotShape): SpotItem[] {
  const out: SpotItem[] = [];
  const skippedMap = (env?.extra?.skipped_windows ?? {}) as Record<string, unknown>;
  const staleList = strList(env?.extra?.stale);
  for (const r of rows(env)) {
    const close = r.fields[closeField];
    if (!close) continue; // 只有涨跌没有收盘的行不成卡
    const note = r.note ?? "";
    const dl = DATE_LINE.exec(note);
    const dropped = /已丢弃不合法行 (\d+) 条/.exec(note);
    const nd = nameDetailOf(note, shape);
    out.push({
      key: r.key,
      name: nd.name || r.key,
      detail: nd.detail,
      repo: nd.repo,
      price: num(close),
      unit: close.unit ?? "",
      date: dl?.[1] ?? close.period ?? "",
      ageDays: dl ? numOrNull(dl[2]!) : null,
      points: dl ? numOrNull(dl[3]!) : null,
      spanFrom: dl?.[4] ?? "",
      spanTo: dl?.[5] ?? "",
      chg1: num(r.fields[`${chgPrefix}_chg1_pct`]),
      chg7: num(r.fields[`${chgPrefix}_chg7_pct`]),
      chg30: num(r.fields[`${chgPrefix}_chg30_pct`]),
      stale: /资料已陈旧/.test(note) || staleList.includes(r.key),
      droppedRows: dropped ? numOrNull(dropped[1]!) : null,
      skipped: skippedTexts(skippedMap[r.key]),
    });
  }
  return out;
}

function spotDataOf(env: Envelope | undefined, closeField: string, chgPrefix: string, shape: SpotShape): SpotData {
  return {
    ...metaOf(env),
    items: spotItemsOf(env, closeField, chgPrefix, shape),
    staleKeys: strList(env?.extra?.stale),
    source: textAt(env?.extra?.source) ?? "",
  };
}

export function commodityFromEnvelope(env: Envelope | undefined): SpotData {
  return spotDataOf(env, "commodity_futures_close", "commodity_futures", "commodity");
}

export function dramFromEnvelope(env: Envelope | undefined): SpotData {
  return spotDataOf(env, "dram_spot_avg", "dram_spot", "dram");
}

/** extra.errors 里「品类: 原因」形状逐项归位（DRAM 的 DDR5 / DDR4 失败卡）；归不了位的 key 为空串 */
export function itemErrors(errors: string[]): Array<{ key: string; msg: string }> {
  return errors.map((s) => {
    const m = /^([A-Za-z0-9_]+):\s*(.+)$/.exec(s.trim());
    return m ? { key: m[1]!, msg: m[2]!.trim() } : { key: "", msg: s.trim() };
  });
}

/* ────────────────────────── 展示 helper（纯函数，视图与测试共用） ────────────────────────── */

/** 百分比形状的数（取数层已给百分数，不再乘 100）；取不到给「—」，不给 0% */
export function fmtPct(v: number | null): string {
  return v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

/** 价格 / 营收：千分位、最多 digits 位小数；取不到给「—」 */
export function fmtNum(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return v.toLocaleString("zh-CN", { maximumFractionDigits: digits });
}

/** 护栏句拆成「怎么读」列表：去掉开头「读法:」再按分号拆 —— 原文透传，不改词 */
export function guardItems(guard: string): string[] {
  return guard.replace(/^读法:\s*/, "").split(/[;；]/).map((s) => s.trim()).filter(Boolean);
}
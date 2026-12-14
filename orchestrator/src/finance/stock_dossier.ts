/**
 * 个股深挖 · 公司档案(stock_dossier 视图):概念 / 板块归属、主营构成与各业务占比、
 * 十大股东、十大流通股东、股本结构(总股本 / 流通股本 / 总市值 / 流通市值)。
 *
 * 为什么单独一个视图:这些端点注册表里一直都有(em_concept_blocks / em_main_business /
 * em_top10_holders / em_top10_free_holders / em_stock_info),研究运行的「公司画像」阶段也取过一部分,
 * 但只落在运行产物里 —— 个股深挖页面上原来一屏都看不到。这里把五路取数聚合成一页只读结果。
 *
 * 口径(写进结果给界面照抄):
 * - 主营占比 / 毛利率是源给的小数(0.86 = 86%),不换算;股东占比是百分数(41.23 = 41.23%)。
 * - 只取最新报告期;股东表带最近两期里的最新一期。
 * - 取不到的整块进 gaps(写明原因),不显示成 0;股东名 / 板块名是源文本,原样透传。
 * - 🔴 不荐股:只描述已披露的结构,不含买卖建议、目标价与择时。
 */
import { fetchEndpoint, ServiceError, type FetchResult, type ServiceContext } from "../service.ts";
import { failedNote, rowsOf } from "./schedule.ts";

export interface ConceptRow { name: string; code: string | null; change_pct: number | null; lead: string | null }
export interface BusinessRow { period: string; split: string; item: string; revenue: number | null; share: number | null; gross_margin: number | null }
export interface HolderRow { rank: number; name: string; shares: number | null; ratio: number | null; change: string | null; holder_type: string | null }
export interface HolderTable { period: string | null; rows: HolderRow[] }

export interface StockDossierResult {
  symbol: string;
  /** 东财个股基本面的公司名 / 行业 / 上市日;缺哪个是哪个 null */
  name: string | null;
  industry: string | null;
  list_date: string | null;
  /** 股本结构:股;市值:元 */
  total_shares: number | null;
  float_shares: number | null;
  market_cap: number | null;
  float_market_cap: number | null;
  concepts: ConceptRow[];
  /** 最新报告期的主营构成,按 SPLIT_ORDER、占比降序 */
  business: BusinessRow[];
  /** 主营构成里出现过的报告期(新→旧);界面用它说明「哪一期的构成」 */
  business_periods: string[];
  holders: HolderTable;
  free_holders: HolderTable;
  fetched_at: string | null;
  cached: boolean;
  generated_at: string;
  gaps: string[];
  sources: string[];
}

/** 主营构成的口径顺序:按产品在前(业务占比的主口径),行业、地区在后。前后端共用同一份 */
export const SPLIT_ORDER = ["按产品", "按行业", "按地区"] as const;

const MAX_AGE_MS = 6 * 3600 * 1000;

const numOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** 长表 record_key = `period|…`,同 key 取资料期最新的一条由 rowsOf 收口 */
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

interface Ev { field?: unknown; value?: unknown; period?: unknown; note?: unknown; record_key?: unknown }
const evidencesOf = (env: unknown): Ev[] => (isObj(env) && Array.isArray(env.evidence) ? (env.evidence as Ev[]) : []);
const envFailed = (env: unknown) => !isObj(env) || env.status === "failed";

/** 板块归属:name 在 value,code 在 record_key,当日涨跌 / 龙头写在 note(`板块代码=…;当日涨跌=…%;龙头=…`) */
export function parseConcepts(env: unknown): ConceptRow[] {
  if (envFailed(env)) return [];
  const rows: ConceptRow[] = [];
  for (const e of evidencesOf(env)) {
    if (e.field !== "board_membership") continue;
    const name = str(e.value);
    if (!name) continue;
    const note = typeof e.note === "string" ? e.note : "";
    const pct = /当日涨跌=(-?\d+(?:\.\d+)?)%/.exec(note);
    const lead = /龙头=(.*)$/.exec(note)?.[1]?.trim();
    rows.push({ name, code: str(e.record_key), change_pct: pct ? Number(pct[1]) : null, lead: lead || null });
  }
  return rows;
}

/** 主营构成:record_key = `period|split|item`;只留最新报告期,按 SPLIT_ORDER → 占比降序 */
export function parseBusiness(env: unknown): { rows: BusinessRow[]; periods: string[] } {
  if (envFailed(env)) return { rows: [], periods: [] };
  const all: BusinessRow[] = [];
  for (const r of rowsOf(env)) {
    const parts = r.key.split("|");
    if (parts.length < 3) continue;
    const [period, split, item] = [parts[0]!, parts[1]!, parts.slice(2).join("|")];
    if (!period || !split || !item) continue;
    const g = (f: string) => numOf(r.f[f]?.value);
    all.push({ period, split, item, revenue: g("main_business_revenue"), share: g("main_business_sales_share"), gross_margin: g("main_business_gross_margin") });
  }
  const periods = [...new Set(all.map((b) => b.period))].sort().reverse();
  const latest = periods[0];
  const rows = all
    .filter((b) => b.period === latest)
    .sort((a, b) => {
      const sa = SPLIT_ORDER.indexOf(a.split as (typeof SPLIT_ORDER)[number]);
      const sb = SPLIT_ORDER.indexOf(b.split as (typeof SPLIT_ORDER)[number]);
      return (sa < 0 ? SPLIT_ORDER.length : sa) - (sb < 0 ? SPLIT_ORDER.length : sb) || (b.share ?? -1) - (a.share ?? -1) || a.item.localeCompare(b.item);
    });
  return { rows, periods };
}

/** 十大股东 / 十大流通股东:record_key = `period|名次(02d)`;name / shares / ratio 各一条证据,
 *  较上期与股东性质写在 name 那条的 note 里(`…;较上期=…(源原文);股东性质=…;…`)。只留最新报告期 */
export function parseHolders(env: unknown, free: boolean): HolderTable {
  if (envFailed(env)) return { period: null, rows: [] };
  const pre = free ? "top10_free_holder" : "top10_holder";
  const byPeriod = new Map<string, HolderRow[]>();
  for (const r of rowsOf(env)) {
    const bar = r.key.indexOf("|");
    if (bar < 0) continue;
    const period = r.key.slice(0, bar);
    const rank = Number.parseInt(r.key.slice(bar + 1), 10);
    if (!period || !Number.isFinite(rank)) continue;
    const name = str(r.f[`${pre}_name`]?.value);
    if (!name) continue;
    const note = typeof r.f[`${pre}_name`]?.note === "string" ? String(r.f[`${pre}_name`]!.note) : r.note;
    const rows = byPeriod.get(period) ?? [];
    rows.push({
      rank, name,
      shares: numOf(r.f[`${pre}_shares`]?.value),
      ratio: numOf(r.f[`${pre}_ratio`]?.value),
      change: /较上期=(.*?)\(源原文\)/.exec(note)?.[1]?.trim() || null,
      holder_type: /股东性质=([^;]+)/.exec(note)?.[1]?.trim() || null,
    });
    byPeriod.set(period, rows);
  }
  const periods = [...byPeriod.keys()].sort().reverse();
  const latest = periods[0] ?? null;
  const rows = (latest ? byPeriod.get(latest) ?? [] : []).sort((a, b) => a.rank - b.rank);
  return { period: latest, rows };
}

/** 东财的上市日给的是 20010827 这种紧凑格式;界面要 2001-08-27,这里补上连字符,别的原样 */
const dashDate = (v: string | null): string | null => (v && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : v);

/** 东财个股基本面:股本 / 市值是数值证据,公司名 / 行业 / 上市日是文本证据(都没 record_key) */
export function parseStockInfo(env: unknown): { name: string | null; industry: string | null; list_date: string | null; total_shares: number | null; float_shares: number | null; market_cap: number | null; float_market_cap: number | null } {
  const empty = { name: null, industry: null, list_date: null, total_shares: null, float_shares: null, market_cap: null, float_market_cap: null };
  if (envFailed(env)) return empty;
  const evs = evidencesOf(env);
  const g = (f: string) => numOf(evs.find((e) => e.field === f && !e.record_key)?.value);
  const t = (f: string) => str(evs.find((e) => e.field === f && !e.record_key)?.value);
  return {
    name: t("company_name"), industry: t("industry_em"), list_date: dashDate(t("list_date")),
    total_shares: g("total_shares"), float_shares: g("float_shares"), market_cap: g("market_cap"), float_market_cap: g("float_market_cap"),
  };
}

/**
 * 一整页档案。五路取数并发(板块 / 主营 / 股东 ×2 / 股本),缺口按发起顺序排,
 * 不按谁先回来 —— 和 earnings_brief 同一套写法。
 */
export async function stockDossier(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<StockDossierResult> {
  const symbol = String(query.symbol ?? "").trim();
  if (!/^\d{6}$/.test(symbol)) throw new ServiceError("bad_query", "公司档案目前只覆盖 A 股 6 位代码(港股 / 美股的 F10 结构不同,还没接)");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const fresh = query.refresh === "1";
  const gapAt: [number, string][] = [];
  let seq = 0;
  const gap = (msg: string, at = seq++) => { gapAt.push([at, msg]); };
  const fetchedAt: string[] = [];
  let cached = false;

  const get = async (label: string, endpoint: string, args: Record<string, unknown>, at: number): Promise<FetchResult | null> => {
    try {
      const r = await fetchEndpoint(ctx, { endpoint, symbol, args, signal, consistency: fresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: MAX_AGE_MS } });
      const env = r.envelope as { status?: string; evidence?: unknown[] };
      if (envFailed(env) || !Array.isArray(env.evidence) || !env.evidence.length) {
        gap(`${label}没取到(${failedNote(env) || "源没有数据"})`, at);
        return null;
      }
      fetchedAt.push(r.fetched_at);
      if (r.cached) cached = true;
      return r;
    } catch (e) {
      if (e instanceof ServiceError && e.code === "cancelled") throw e;
      gap(`${label}没取到(${e instanceof Error ? e.message.slice(0, 80) : String(e)})`, at);
      return null;
    }
  };

  // 缺口位置在发起时就占好(0–4),并发回来谁先谁后不影响排序
  const [info, boards, biz, holders, free] = await Promise.all([
    get("股本结构", "em_stock_info", {}, 0),
    get("板块归属", "em_concept_blocks", {}, 1),
    get("主营构成", "em_main_business", { periods: 1 }, 2),
    get("十大股东", "em_top10_holders", { free: false, periods: 2 }, 3),
    get("十大流通股东", "em_top10_free_holders", { free: true, periods: 2 }, 4),
  ]);

  const basics = info ? parseStockInfo(info.envelope) : { name: null, industry: null, list_date: null, total_shares: null, float_shares: null, market_cap: null, float_market_cap: null };
  const concepts = boards ? parseConcepts(boards.envelope) : [];
  if (boards && !concepts.length) gap("板块归属里没有可读的板块");
  const business = biz ? parseBusiness(biz.envelope) : { rows: [], periods: [] };
  if (biz && !business.rows.length) gap("主营构成里没有可读的分项");
  const holderTable = holders ? parseHolders(holders.envelope, false) : { period: null, rows: [] };
  if (holders && !holderTable.rows.length) gap("十大股东里没有可读的记录");
  const freeTable = free ? parseHolders(free.envelope, true) : { period: null, rows: [] };
  if (free && !freeTable.rows.length) gap("十大流通股东里没有可读的记录");

  return {
    symbol,
    name: basics.name, industry: basics.industry, list_date: basics.list_date,
    total_shares: basics.total_shares, float_shares: basics.float_shares, market_cap: basics.market_cap, float_market_cap: basics.float_market_cap,
    concepts,
    business: business.rows, business_periods: business.periods,
    holders: holderTable, free_holders: freeTable,
    fetched_at: fetchedAt.length ? [...fetchedAt].sort()[0]! : null,
    cached,
    generated_at: now.toISOString(),
    gaps: gapAt.sort((a, b) => a[0] - b[0]).map((x) => x[1]),
    sources: ["东财 F10 · 板块归属", "东财 F10 · 主营构成", "东财 F10 · 十大股东 / 十大流通股东", "东财个股基本面(股本 / 市值)"],
  };
}
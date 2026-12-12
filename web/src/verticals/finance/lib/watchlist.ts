/**
 * 自选股 —— **存在用户自有台账里**（`watch` 种类），不是浏览器缓存。
 * 理由与研究记录相同：清缓存不该让自选消失，而且 agent 要读得到。
 *
 * ⚠️ 读同步 / 写异步，缓存在 React 挂载前灌好（见 `main.tsx`）。
 *
 * 🔴 台账里的 `name` 只是**兜底**：界面上加自选的几条路大多只写代码（增量加一只、整表保存的差集），
 *    名称是灌缓存时从批量行情（tx_quotes_batch，与候选池 / 异动接近度同一个端点）补进 `names` 的，
 *    补到的名称顺手写回台账（下次灌缓存直接读到，不再取行情）。行情不通 / 超时就不补 ——
 *    界面退回显示代码，**不编名称**。
 */
import { backend, rows, str, type LedgerRecord } from "./backend.ts";
import { normalizeMarketSymbol, quoteQueryOfSymbol, symbolFromQuoteKey } from "./marketSymbol.ts";

let cache: string[] = [];
/** 代码 → 名称（台账里记下的 + 灌缓存时从行情补的）：行情没回来时兜底显示（用户导入过名称的股票不该显示成代码）。
 *  只在 hydrateWatch 提交，与 cache 同步刷新；其他路径不许顺手改它。 */
let names = new Map<string, string>();
/** 已经排进队、还没写进台账的「加一只」：重读台账时补回缓存，别的页面这时读到的列表里也有它 */
const pending = new Set<string>();

/** 台账 `name` 字段的上限（ledger_kinds 的 TEXT(40)）：超长先截，别让一次保存整条被校验拒掉 */
const NAME_MAX = 40;
const cleanName = (v: unknown): string => (typeof v === "string" ? v.trim().slice(0, NAME_MAX) : "");

/** 批量行情每次最多几只：编排器取数入口的 args 数组上限（MAX_ARG_ARR），与候选池同口径 */
const QUOTE_CHUNK = 50;
/** 名称回填的上限：行情不通时到点就放弃这一轮（界面先显示代码），不让首屏和保存一直等 */
const NAME_FILL_TIMEOUT_MS = 3_000;

/** 到点放弃但不真取消：慢回包回来时 race 已经定了，结果被忽略（不会有未处理的拒绝） */
function bounded<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** 批量行情 → 代码 → 名称（record_key 回规范代码、security_name 是名称，与 api.ts 的 quoteMap 同一套映射）。
 *  超过一批按 50 只分批；某一批失败只少那一批的名称，不把别的批拖下水。 */
async function quoteNamesOf(codes: string[]): Promise<Map<string, string>> {
  const queries = codes.map(quoteQueryOfSymbol).filter((q): q is string => q !== null);
  if (!queries.length) return new Map();
  const chunks: string[][] = [];
  for (let i = 0; i < queries.length; i += QUOTE_CHUNK) chunks.push(queries.slice(i, i + QUOTE_CHUNK));
  const envs = await Promise.all(chunks.map((ch) =>
    backend.fetch("tx_quotes_batch", { args: { codes: ch } }).then((r) => r.envelope).catch(() => null)));
  const out = new Map<string, string>();
  for (const e of envs) {
    if (!e) continue;
    for (const r of rows(e)) {
      const sym = symbolFromQuoteKey(r.key);
      const nm = cleanName(str(r.fields.security_name));
      if (sym && nm && !out.has(sym)) out.set(sym, nm);
    }
  }
  return out;
}

/** 台账里当前的 代码 → 记录 id / 名称 / 整条记录。同一代码有多条时保留第一条，其余当重复处理。
 *  纯查询：不碰任何模块级状态（names 的提交只发生在 hydrateWatch）。 */
async function currentIds(): Promise<{ ids: Map<string, string>; dupes: string[]; names: Map<string, string>; records: Map<string, LedgerRecord> }> {
  const led = await backend.ledger();
  const recs: LedgerRecord[] = led.records.watch ?? [];
  const ids = new Map<string, string>();
  const dupes: string[] = [];
  const fresh = new Map<string, string>();
  const records = new Map<string, LedgerRecord>();
  for (const r of recs) {
    const c = normalizeMarketSymbol(r.symbol);
    if (!c) continue;
    const nm = typeof r.name === "string" ? r.name : null;
    if (nm && !fresh.has(c)) fresh.set(c, nm);
    if (ids.has(c)) dupes.push(r.id);
    else { ids.set(c, r.id); records.set(c, r); }
  }
  return { ids, dupes, names: fresh, records };
}

/** 台账里该代码的名称；没有则 null（调用方再往代码兜底） */
export function watchNameOf(code: string): string | null {
  return names.get(code) ?? null;
}

/** 自选页显示用的名称:行情名 → 台账里存的名称 → 代码。显示、排序、提示文字都用这一个,免得排序和显示对不上 */
export function watchDisplayName(code: string, quoteName?: string | null): string {
  return quoteName || watchNameOf(code) || code;
}

/**
 * 🔴 慢快照不许覆盖新缓存:hydrate 在途时若有写入完成,先发的那次 hydrate 会带回
 *    **不含新记录的旧快照**,落地后表现为"刚存的东西不见了"。用序号丢弃过期结果。
 */
let seq = 0;
/** `nameFillMs` 只给测试收紧上限用;页面一律走默认。 */
export async function hydrateWatch(nameFillMs = NAME_FILL_TIMEOUT_MS): Promise<void> {
  const mine = ++seq;
  const { ids, names: fresh, records } = await currentIds();
  if (mine !== seq) return;   // 期间又发生了一次 hydrate,以更晚那次为准
  cache = [...ids.keys(), ...[...pending].filter((c) => !ids.has(c))];
  names = fresh;
  // 台账里没名称的（界面上加的大多只写了代码）从批量行情补;补不到就维持代码,不让界面一直等
  const missing = cache.filter((c) => !names.has(c));
  if (missing.length) await fillMissingNames(missing, records, mine, nameFillMs);
}

/**
 * 把缺名称的自选从行情补进 `names`,补到的顺手写回台账（下次灌缓存直接读到）。
 * 🔴 全程尽力而为:行情失败 / 超时 / 写回失败都只意味着「这轮没补上」,不抛错、不挡 hydrate。
 * ⚠️ 期间又发生了一次 hydrate（序号变了）就整轮放弃,别把旧快照的名称盖到新缓存上。
 */
async function fillMissingNames(missing: string[], records: Map<string, LedgerRecord>, mine: number, timeoutMs: number): Promise<void> {
  let resolved: Map<string, string>;
  try {
    resolved = await bounded(quoteNamesOf(missing), timeoutMs);
  } catch {
    return;   // 行情没回来:台账名称 / 代码照旧
  }
  if (mine !== seq) return;
  const inCache = new Set(cache);
  const merged = new Map(names);
  const toPersist: { rec: LedgerRecord; name: string }[] = [];
  for (const c of missing) {
    const nm = resolved.get(c);
    if (!nm || !inCache.has(c) || merged.has(c)) continue;
    merged.set(c, nm);
    const rec = records.get(c);   // 还没写进台账的（排队中）只进缓存
    if (rec) toPersist.push({ rec, name: nm });
  }
  names = merged;
  if (!toPersist.length) return;
  // 整条替换会连 tag / note 一起留下（upsert 不按字段合并）;带 id 更新,失败只算这条没补上
  try {
    await bounded(Promise.all(toPersist.map(({ rec, name }) =>
      backend.ledgerSave("watch", { ...rec, name }).catch(() => undefined))), timeoutMs);
  } catch { /* 写回失败:这轮没补上而已,台账里还是没名称,下轮再补;不许把 hydrate 拖成失败 */ }
}

/** ⚠️ 返回**副本**:直接交出内部数组的话,调用方一个 `sort()` / `push()` 就改了缓存而没写台账 */
export function loadWatch(): string[] {
  return [...cache];
}

/**
 * 把列表写回台账（差集增删）。
 *
 * 🔴 **每次都以台账的真实状态算差集，不信任内存里的映射。**
 *    信内存的话，只要那份映射不是最新的（模块被重新加载过、另一个标签页写过），
 *    "已经有了"就会判成"还没有" ⇒ **静默写出重复记录**。
 *
 * 同一页面里的保存会排队，避免「先加 AAPL、紧接着加港股」时旧保存反过来删掉新代码。
 * ⚠️ 不同浏览器标签页仍是两个 JS 进程；真正的跨标签唯一性要在台账侧加唯一约束。
 * ⚠️ 中途失败时台账已经被改了一半 ⇒ **缓存一律以重读结果为准**，
 *    不能停在"写之前"或"想写成"的状态：那两种都会让界面显示一个从未存在过的列表。
 */
let saveQueue: Promise<void> = Promise.resolve();

async function writeWatch(want: string[], knownNames?: Record<string, string>): Promise<void> {
  try {
    const { ids, dupes } = await currentIds();
    for (const id of dupes) await backend.ledgerDelete("watch", id); // 顺手清掉历史重复
    for (const c of want) {
      if (ids.has(c)) continue;
      // 名称是调用方已经认出来的（搜索命中的名字）就一并记下;只认得代码的留空,灌缓存时从行情补
      const nm = cleanName(knownNames?.[c]);
      await backend.ledgerSave("watch", nm ? { symbol: c, name: nm } : { symbol: c });
    }
    for (const [c, id] of ids) {
      if (!want.includes(c)) await backend.ledgerDelete("watch", id);
    }
  } finally {
    // 成功也好、写到一半炸了也好,缓存都刷成台账此刻的真实内容
    await hydrateWatch().catch(() => { /* 连重读都失败:保留旧缓存,错误由上面抛出去 */ });
  }
}

/**
 * 加一只（排队、增量）。轮到它时读台账的最新内容再追加，**不拿缓存拼整张列表去 saveWatch**：
 * 缓存要等前一次写完、重读回来才更新，连着加两只时第二次拼出的列表里没有第一只，
 * 而 saveWatch 会删掉列表外的记录 ⇒ 刚加的上一只被删（Codex 审计 2026-10-09 C3）。
 *
 * `name` 给得出来就给（个股页加自选时手里就有行情名）；给不出来留空，灌缓存时从行情补。
 */
export function addWatch(code: string, name?: string): Promise<void> {
  const c = normalizeMarketSymbol(code);
  if (!c) return Promise.reject(new Error(`代码不对：${code}`));
  const nm = cleanName(name);
  const before = cache.includes(c);
  pending.add(c);
  if (!before) cache = [...cache, c];
  const work = saveQueue.catch(() => undefined).then(async () => {
    let confirmed = false;
    try {
      const { ids } = await currentIds();
      if (!ids.has(c)) await backend.ledgerSave("watch", nm ? { symbol: c, name: nm } : { symbol: c });
      confirmed = true;
    } finally {
      pending.delete(c);
      await hydrateWatch().catch(() => {
        // 连重读都失败：这一只没确认写进去，就从缓存撤掉（加之前就在的不动）。
        // 不撤的话页面按缓存显示「已在自选」、按钮锁死，恢复连接后也没法重试（审计第二轮，C3 修复引入）。
        // 写了一半才断（其实存上了）也没关系：重试时先读台账，已经有了就不再写
        if (!confirmed && !before) cache = cache.filter((x) => x !== c);
      });
    }
  });
  saveQueue = work.catch(() => undefined);
  return work;
}

/** `knownNames`：代码 → 已经认出来的名称（搜索命中等），新记录带上；没给的留空，灌缓存时从行情补 */
export function saveWatch(codes: string[], knownNames?: Record<string, string>): Promise<void> {
  const want = [...new Set(codes.map(normalizeMarketSymbol).filter((c): c is string => c !== null))];
  const work = saveQueue.catch(() => undefined).then(() => writeWatch(want, knownNames));
  // 队列自身吞掉失败以便后续保存继续；本次调用仍拿到 work 的原始成功 / 失败。
  saveQueue = work.catch(() => undefined);
  return work;
}


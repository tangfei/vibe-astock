/**
 * 自选名称:台账里大多只有代码(界面上加自选的几条路都只写代码),
 * 灌缓存时要从批量行情(tx_quotes_batch)把名称补进缓存、顺手写回台账;
 * 行情不通 / 超时就不补,界面退回代码 —— 不编名称。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { addWatch, hydrateWatch, loadWatch, saveWatch, watchDisplayName, watchNameOf } from "../src/verticals/finance/lib/watchlist.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

interface WRow { id: string; symbol: string; name?: string; tag?: string; note?: string }
const AT = "2026-12-01T09:00:00+08:00";

/** 内存台账:带 id 的保存 = 整条替换(与 Core 的 upsert 同语义),不然名称写回会把 tag / note 测丢 */
function fakeLedger(initial: WRow[] = []) {
  const rows: WRow[] = initial.map((r) => ({ ...r }));
  let n = 0;
  const original = { ledger: backend.ledger, save: backend.ledgerSave, del: backend.ledgerDelete, fetch: backend.fetch };
  const originalWatchAction = backend.watchWorkspaceAction;
  backend.watchWorkspaceAction = async (body) => {
    const row = rows.find((r) => r.id === body.id);
    if (body.action === "fill_name" && row && !row.name && typeof body.name === "string") row.name = body.name;
    return { groups: [], rows: [] };
  };
  const asRecord = (r: WRow) => ({
    id: r.id, kind: "watch", created_at: AT, updated_at: AT, symbol: r.symbol,
    ...(r.name !== undefined ? { name: r.name } : {}), ...(r.tag !== undefined ? { tag: r.tag } : {}), ...(r.note !== undefined ? { note: r.note } : {}),
  });
  backend.ledger = async () => ({ records: { watch: rows.map(asRecord) } }) as never;
  backend.ledgerSave = async (_k: string, rec: Record<string, unknown>) => {
    const fields = {
      symbol: String(rec.symbol),
      ...(typeof rec.name === "string" ? { name: rec.name } : {}),
      ...(typeof rec.tag === "string" ? { tag: rec.tag } : {}),
      ...(typeof rec.note === "string" ? { note: rec.note } : {}),
    };
    if (rec.id !== undefined) {
      const i = rows.findIndex((r) => r.id === String(rec.id));
      if (i < 0) throw new Error(`not_found:${String(rec.id)}`);
      rows[i] = { id: String(rec.id), ...fields } as WRow;
      return asRecord(rows[i]) as never;
    }
    const r: WRow = { id: `w${++n}`, ...fields } as WRow;
    rows.push(r);
    return asRecord(r) as never;
  };
  backend.ledgerDelete = async (_k: string, id: string) => {
    const i = rows.findIndex((r) => r.id === id);
    if (i >= 0) rows.splice(i, 1);
    return { removed: true } as never;
  };
  return { rows, restore: () => Object.assign(backend, { ledger: original.ledger, ledgerSave: original.save, ledgerDelete: original.del, fetch: original.fetch, watchWorkspaceAction: originalWatchAction }) };
}

/** tx_quotes_batch 的信封:record_key + security_name(与编排器 abnormal.test.ts 的假端点同一形状) */
const quoteEnv = (names: Record<string, string>): unknown => ({
  status: "ok",
  evidence: Object.entries(names).map(([key, name]) => ({ record_key: key, field: "security_name", value: name })),
});

/** 假行情:`map` 按腾讯入参写法(600519 / hk00700 / usAAPL)给名称;`calls` 记下每次问了哪些代码 */
function stubQuotes(map: Record<string, string>, calls?: string[][]) {
  backend.fetch = (async (endpoint: string, opts?: { args?: Record<string, unknown> }) => {
    if (endpoint !== "tx_quotes_batch") throw new Error(`unexpected endpoint: ${endpoint}`);
    const codes = (opts?.args?.codes as string[]) ?? [];
    calls?.push(codes);
    const out: Record<string, string> = {};
    for (const c of codes) { const nm = map[c]; if (nm) out[c] = nm; }
    return { envelope: quoteEnv(out) };
  }) as never;
}

test("灌缓存:台账里没名称的从批量行情补,补到的写回台账;再灌不再取行情", async () => {
  const f = fakeLedger([
    { id: "w1", symbol: "600519", tag: "白酒" },
    { id: "w2", symbol: "00700.HK" },
    { id: "w3", symbol: "AAPL", name: "苹果" },
  ]);
  const calls: string[][] = [];
  stubQuotes({ "600519": "贵州茅台", hk00700: "腾讯控股" }, calls);
  try {
    await hydrateWatch();
    assert.equal(watchNameOf("600519"), "贵州茅台");
    assert.equal(watchDisplayName("00700.HK"), "腾讯控股");
    assert.equal(watchNameOf("AAPL"), "苹果", "台账里已有的名称不被行情盖");
    assert.deepEqual(calls, [["600519", "hk00700"]], "只给缺名称的代码取行情");
    // 写回台账:名称补上,用户自己的 tag 留着
    assert.equal(f.rows[0].name, "贵州茅台");
    assert.equal(f.rows[0].tag, "白酒");
    assert.equal(f.rows[1].name, "腾讯控股");
    // 再灌一次:名称都在台账里了,不再取行情
    calls.length = 0;
    await hydrateWatch();
    assert.deepEqual(calls, [], "补过一轮之后不再重复取行情");
    assert.equal(watchNameOf("600519"), "贵州茅台");
    assert.deepEqual(loadWatch(), ["600519", "00700.HK", "AAPL"]);
  } finally { f.restore(); }
});

test("缺名称的超过 50 只:按 50 一批取(编排器取数入口的 args 数组上限)", async () => {
  const initial: WRow[] = Array.from({ length: 60 }, (_, i) => ({ id: `w${i}`, symbol: String(600000 + i) }));
  const f = fakeLedger(initial);
  const calls: string[][] = [];
  const map: Record<string, string> = {};
  for (const r of initial) map[r.symbol] = `股票${r.symbol}`;
  stubQuotes(map, calls);
  try {
    await hydrateWatch();
    assert.equal(calls.length, 2, "60 只分两批");
    assert.equal(calls[0].length, 50);
    assert.equal(calls[1].length, 10);
    assert.equal(watchNameOf("600000"), "股票600000");
    assert.equal(watchNameOf("600059"), "股票600059");
  } finally { f.restore(); }
});

test("行情不通:灌缓存不失败、不编名称,界面退回代码", async () => {
  const f = fakeLedger([{ id: "w1", symbol: "600519" }]);
  backend.fetch = (async () => { throw new Error("连不上"); }) as never;
  try {
    await hydrateWatch();
    assert.deepEqual(loadWatch(), ["600519"]);
    assert.equal(watchNameOf("600519"), null);
    assert.equal(watchDisplayName("600519"), "600519");
  } finally { f.restore(); }
});

test("行情挂着不回:名称回填到点放弃,灌缓存照常返回(首屏不等行情)", async () => {
  const f = fakeLedger([{ id: "w1", symbol: "600519" }]);
  backend.fetch = (() => new Promise(() => {})) as never;
  try {
    const t0 = Date.now();
    await hydrateWatch(50);
    assert.ok(Date.now() - t0 < 2_000, "到点就返回,不等行情");
    assert.equal(watchNameOf("600519"), null);
  } finally { f.restore(); }
});

test("写入侧:加自选带上已认出的名称;给不出的留空,由灌缓存补;超长截到台账上限", async () => {
  const f = fakeLedger();
  backend.fetch = (async () => { throw new Error("取不到"); }) as never;
  try {
    await addWatch("600519", "贵州茅台");
    assert.deepEqual(f.rows.map((r) => [r.symbol, r.name ?? null]), [["600519", "贵州茅台"]]);
    await saveWatch(["600519", "300750", "AAPL"], { "300750": "宁德时代" });
    assert.deepEqual(f.rows.map((r) => [r.symbol, r.name ?? null]), [["600519", "贵州茅台"], ["300750", "宁德时代"], ["AAPL", null]]);
    // 名称超过台账 TEXT(40):截断而不是让整条保存被校验拒掉
    await addWatch("000001", "名".repeat(50));
    assert.equal(f.rows.find((r) => r.symbol === "000001")?.name?.length, 40);
  } finally { f.restore(); }
});

test("首页自选卡:行情没回来也显示缓存里补好的名称;行情名优先", async () => {
  await withRenderer(async (r) => {
    // SSR 图里单独灌缓存:组件读的 watchlist / backend 就是这张图里的实例
    const backendMod = await r.load("/src/verticals/finance/lib/backend.ts");
    const wl = await r.load("/src/verticals/finance/lib/watchlist.ts");
    const orig = { ledger: backendMod.backend.ledger, save: backendMod.backend.ledgerSave, fetch: backendMod.backend.fetch };
    backendMod.backend.ledger = (async () => ({ records: { watch: [
      { id: "w1", kind: "watch", created_at: AT, updated_at: AT, symbol: "600519" },
      { id: "w2", kind: "watch", created_at: AT, updated_at: AT, symbol: "00700.HK", name: "腾讯控股" },
    ] } })) as never;
    backendMod.backend.ledgerSave = (async () => ({ id: "w1" })) as never;
    backendMod.backend.fetch = (async () => ({ envelope: quoteEnv({ "600519": "贵州茅台" }) })) as never;
    try {
      await wl.hydrateWatch();
      const { WatchCard } = await r.load("/src/verticals/finance/components/HomeDashboard.tsx");
      const { MemoryRouter } = await r.load("react-router-dom");
      const live = { quotes: {}, polling: false, updatedAt: null, error: null };
      const text = textOf(r.html(() => createElement(MemoryRouter, null,
        createElement(WatchCard, { codes: ["600519", "00700.HK"], quotes: {}, live })), {}));
      assert.match(text, /贵州茅台/, "缓存补上的名称:行情没回来也显示");
      assert.match(text, /腾讯控股/, "台账里记下的名称照常");
      assert.match(text, /600519/, "代码跟着名称一起显示");
      const quoted = textOf(r.html(() => createElement(MemoryRouter, null,
        createElement(WatchCard, { codes: ["600519"], quotes: { "600519": { name: "贵州茅台(行情)" } }, live })), {}));
      assert.match(quoted, /贵州茅台\(行情\)/, "行情名优先于缓存名");
    } finally { Object.assign(backendMod.backend, orig); }
  });
});

// 指数贡献分页:用夹具渲染 IndexContribView,断言用户看得到什么 —— 失真读数、贡献榜两头、停牌与缺记「缺」不填 0。
// 另钉两件事:指数选择器的清单由响应驱动(前端不自己编一份),换指数 → 第二次请求带 index=。
// 字段照 web/src/verticals/finance/shortline/viewTypes.ts(与后端 index_contrib.ts 同构)。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const DIR = "/src/verticals/finance/shortline";

const R = {
  index: { id: "hs300", label: "沪深300", code: "000300", provider: "csi", quote_code: "sh000300" },
  available: true,
  reason: null,
  weight_as_of: "2026-11-28", weight_count: 5, weight_full: true, weight_sum: 100,
  index_change_pct: 1.5, index_price: 4215.3, quote_time: "15:00:03",
  counted: 4, missing_quotes: 0, halted: 1,
  up: 3, down: 1, flat: 0, equal_avg: 1.125, equal_median: 1.25,
  sum_contrib_pp: 0.8, counted_weight: 90, top5_share: 1,
  top: [
    { symbol: "600001", name: "甲", weight_pct: 40, change_pct: 2.0, contrib_pp: 0.8, halted: false },
    { symbol: "600005", name: "戊", weight_pct: 5, change_pct: 3.0, contrib_pp: 0.15, halted: false },
    { symbol: "600003", name: "丙", weight_pct: 20, change_pct: 0.5, contrib_pp: 0.1, halted: false },
    { symbol: "600002", name: "乙", weight_pct: 25, change_pct: -1.0, contrib_pp: -0.25, halted: false },
  ],
  bottom: [
    { symbol: "600002", name: "乙", weight_pct: 25, change_pct: -1.0, contrib_pp: -0.25, halted: false },
    { symbol: "600003", name: "丙", weight_pct: 20, change_pct: 0.5, contrib_pp: 0.1, halted: false },
    { symbol: "600005", name: "戊", weight_pct: 5, change_pct: 3.0, contrib_pp: 0.15, halted: false },
    { symbol: "600001", name: "甲", weight_pct: 40, change_pct: 2.0, contrib_pp: 0.8, halted: false },
  ],
  distortion: { gap_pp: 0.38, reading: "沪深300 +1.50%,成分等权平均 +1.13%,指数比等权高 0.38 个百分点 —— 涨幅集中在权重股(前五大贡献合计 +0.80 个百分点);有行情的 4 只里上涨 3 · 下跌 1 · 平盘 0" },
  summary: "沪深300 +1.50%:贡献分解覆盖 4/5 只,合计 +0.80 个百分点,最大贡献 甲 +0.80 个百分点(权重 40%,当日 +2.00%),等权平均 +1.13%,上涨 3 · 下跌 1 · 平盘 0",
  note: "贡献点 = 成分权重 × 当日涨跌幅(百分点);权重是月度收盘口径,贡献点是近似分解;榜是分解不是推荐。",
  timeliness: "腾讯实时快照:盘中为此刻,收盘后为收盘口径;这一页是当下 / 收盘口径的读数,不随复盘日期变。",
  generated_at: "2026-10-10T08:00:00.000Z",
  gaps: ["腾讯行情没有返回 1 只:600004(停牌无报价)"],
  source: "中证官网权重文件 + 腾讯批量行情",
};

test("指数贡献:失真读数、贡献榜两头、权重口径都看得见;停牌标出来", async () => {
  await withRenderer(async (r) => {
    const { IndexContribView, indexContribSummary } = await r.load(`${DIR}/IndexContribTab.tsx`);
    const t = textOf(r.html(IndexContribView, { r: R }));

    // 横幅:摘要 + 口径 + 时效(不随复盘日期变)
    assert.match(t, /贡献分解覆盖 4\/5 只,合计 \+0\.80 个百分点/);
    assert.match(t, /不随复盘日期变/);

    // 指数与成分:KPI 一格一格都在
    assert.match(t, /指数与成分\(沪深300\)/);
    assert.match(t, /指数涨跌幅 \+1\.50% 行情时间 15:00:03/);
    assert.match(t, /成分等权平均 \+1\.1[23]% 中位 \+1\.25%/);
    assert.match(t, /失真\(指数 − 等权\) \+0\.38 权重股拉着走/);
    assert.match(t, /涨 : 跌 : 平 3 : 1 : 0 有行情的 4 只里/);
    assert.match(t, /贡献覆盖 4 只 停牌 1 · 没取到行情 0/);
    assert.match(t, /贡献合计 \+0\.80 前五名占绝对贡献 100%/);
    assert.match(t, /权重口径 2026-11-28 合计 100%/);

    // 失真读数整句
    assert.match(t, /指数比等权高 0\.38 个百分点 —— 涨幅集中在权重股\(前五大贡献合计 \+0\.80 个百分点\);有行情的 4 只里上涨 3 · 下跌 1 · 平盘 0/);

    // 贡献榜两头:名字 + 代码 + 权重 + 当日 + 贡献点
    assert.match(t, /贡献最大\(前 10\)/);
    assert.match(t, /1 甲 600001 40% \+2\.00% \+0\.80/);
    assert.match(t, /拖累最大\(前 10\)/);
    assert.match(t, /1 乙 600002 25% -1\.00% -0\.25/);

    // 缺口与来源
    assert.match(t, /腾讯行情没有返回 1 只:600004\(停牌无报价\)/);
    assert.match(t, /来源:中证官网权重文件 \+ 腾讯批量行情/);

    // 停牌那只在榜里时标「停牌」
    const withHalted = { ...R, top: [...R.top, { symbol: "600004", name: "丁", weight_pct: 10, change_pct: -0.5, contrib_pp: -0.05, halted: true }] };
    assert.match(textOf(r.html(IndexContribView, { r: withHalted })), /丁 600004 停牌/);

    // AI 页面上下文
    const s = indexContribSummary(R);
    assert.match(s, /沪深300 贡献分解\(sh000300\)/);
    assert.match(s, /失真:沪深300 \+1\.50%,成分等权平均 \+1\.13%/);
    assert.match(s, /贡献前五:1\.甲\(600001\) 贡献 \+0\.80 个百分点\(权重 40%,当日 \+2\.00%\)/);
    assert.match(s, /拖累前五:1\.乙\(600002\) 贡献 -0\.25 个百分点/);
    assert.match(s, /权重文件截至 2026-11-28,合计 100%/);
    assert.match(s, /缺口:腾讯行情没有返回 1 只/);
  });
});

test("指数贡献:整榜没算出来写原因;榜画空态;权重全表没读到时口径写明", async () => {
  await withRenderer(async (r) => {
    const { IndexContribView, indexContribSummary } = await r.load(`${DIR}/IndexContribTab.tsx`);
    const off = { ...R, available: false, reason: "贡献点一只都没算出来(权重或行情缺口 2 项)", counted: 0, index_change_pct: null, index_price: null, quote_time: null, up: null, down: null, flat: null, equal_avg: null, equal_median: null, sum_contrib_pp: null, top5_share: null, top: [], bottom: [], distortion: null };
    const t = textOf(r.html(IndexContribView, { r: off }));
    assert.match(t, /这一项没算出来:贡献点一只都没算出来\(权重或行情缺口 2 项\)/);
    assert.match(t, /一只贡献点都没算出来\(权重或行情缺口,见下方\)/, "两张榜都是空态");
    assert.doesNotMatch(t, /中位/, "整榜没算出来时 KPI 格不画,只写原因");
    const s = indexContribSummary(off);
    assert.match(s, /整榜没算出来:贡献点一只都没算出来/);

    const partial = { ...R, weight_full: false, weight_sum: 65, gaps: ["权重全表没读到,只用了证据里的前 2 只", ...R.gaps] };
    const s2 = indexContribSummary(partial);
    assert.match(s2, /合计 65%\(\全表没读到,只用了证据里的部分\)/);
  });
});

/** 后端 CONTRIB_INDEXES 的十只(INDEX_UNIVERSES 里有核验过行情代码的七只 + CONTRIB_EXTRA 三只;选择器的清单由响应驱动,前端不自己编一份) */
const INDEXES = [
  { id: "hs300", label: "沪深300" }, { id: "a500", label: "中证A500" }, { id: "zz500", label: "中证500" },
  { id: "zz1000", label: "中证1000" }, { id: "sz50", label: "上证50" }, { id: "kc50", label: "科创50" },
  { id: "cyb", label: "创业板指" }, { id: "shcomp", label: "上证综指" }, { id: "szcomp", label: "深证成指" },
  { id: "bj50", label: "北证50" },
];

test("指数选择器:清单由响应驱动,选中的那项标出来;清单没读到就写清楚,不摆一排点不动的按钮", async () => {
  await withRenderer(async (r) => {
    const { IndexPicker, INDEX_PICKER_HINT, IndexContribTab } = await r.load(`${DIR}/IndexContribTab.tsx`);
    const html = r.html(IndexPicker, { indexes: INDEXES, value: "hs300", onChange: () => {} });
    const t = textOf(html);
    assert.match(html, /role="group" aria-label="看哪个指数"/);
    assert.equal((html.match(/<button/g) ?? []).length, 10, "十只指数一个不少");
    for (const x of INDEXES) assert.ok(t.includes(x.label), `${x.label} 没画出来`);
    assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1, "只有选中的沪深300 标着 pressed");
    assert.match(html, /aria-pressed="false"/);
    // 清单没读到:说清楚,并且不画按钮(点不动的按钮比没有更糟)
    const empty = textOf(r.html(IndexPicker, { indexes: [], value: undefined, onChange: () => {} }));
    assert.match(empty, /指数清单这次没读到,下面是默认指数的读数/);
    assert.doesNotMatch(empty, /<button/);
    // 分页首屏:换指数的成本写在旁边(成分多的指数要跑十几秒)
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const Page = () => createElement(AiPageProvider, null, createElement(IndexContribTab, { day: "2026-10-10", refreshNonce: 0, onBusy: () => {} }));
    const tab = textOf(r.html(Page, {}));
    assert.match(tab, /指数清单这次没读到,下面是默认指数的读数/, "还在取数时清单是空的,照实说");
    assert.match(tab, /换指数会重取:权重文件按天缓存,行情批每次现取;成分多的指数\(上证综指 2000 多只\)要跑十几秒/);
    assert.match(tab, /指数贡献加载中…/);
    assert.ok(INDEX_PICKER_HINT.includes("十几秒"));
  });
});

test("请求契约:换指数 → 第二次请求带 index=(第一次不带);刷新带 refresh=1;当下口径不发 date、云图带 metric", async () => {
  // SSR 首屏跑不了 effect,所以钉在请求构造这一层:useShortlineView / useNowView 把 index、metric 原样交给 backend
  const urls: string[] = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify(R), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.shortlineView("index_contrib", { date: "2026-10-10" });
    await backend.shortlineView("index_contrib", { date: "2026-10-10", index: "shcomp" });
    await backend.shortlineView("index_contrib", { date: "2026-10-10", index: "shcomp", refresh: true });
    await backend.shortlineView("shortline_history", { date: "2026-10-10", days: 5 });
    await backend.shortlineView("market_treemap", { metric: "amount" });
    await backend.shortlineView("shortline_stock_flow", {});
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(urls.length, 6);
  assert.match(urls[0]!, /^\/api\/view\/index_contrib\?date=2026-10-10$/, "第一次不带 index(用后端的默认指数)");
  assert.match(urls[1]!, /^\/api\/view\/index_contrib\?date=2026-10-10&index=shcomp$/, "换了指数,第二次带 index=");
  assert.match(urls[2]!, /refresh=1/, "段头刷新带 refresh=1 现取");
  assert.match(urls[2]!, /index=shcomp/, "换了指数,刷新那一次照样带 index=");
  assert.match(urls[3]!, /days=5/);
  assert.match(urls[4]!, /^\/api\/view\/market_treemap\?metric=amount$/, "云图的面积口径进查询参数");
  assert.doesNotMatch(urls[4]!, /date=/, "当下口径不发 date(后端本就忽略它)");
  assert.match(urls[5]!, /^\/api\/view\/shortline_stock_flow\?$/, "资金流分页两个参数都不带");
});
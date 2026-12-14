import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { dossierSummary, pctText, ratioText, sharesText, type StockDossierResult } from "../src/verticals/finance/lib/stockDossier.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const CARD = "/src/verticals/finance/components/CompanyDossierCard.tsx";
const read = (p: string) => readFileSync(new URL(`../src/verticals/finance/${p}`, import.meta.url), "utf8");

const RES: StockDossierResult = {
  symbol: "600519", name: "贵州茅台", industry: "白酒", list_date: "2001-08-27",
  total_shares: 1.256e9, float_shares: 1.256e9, market_cap: 1.58e12, float_market_cap: 1.58e12,
  concepts: [
    { name: "白酒", code: "BK0475", change_pct: 1.23, lead: "贵州茅台" },
    { name: "贵州板块", code: "BK0169", change_pct: null, lead: null },
  ],
  business: [
    { period: "2025-12-31", split: "按产品", item: "茅台酒", revenue: 8.6e10, share: 0.8642, gross_margin: 0.92 },
    { period: "2025-12-31", split: "按产品", item: "系列酒", revenue: 1.1e10, share: 0.11, gross_margin: 0.8 },
    { period: "2025-12-31", split: "按地区", item: "国内", revenue: 9e10, share: 0.9, gross_margin: null },
  ],
  business_periods: ["2025-12-31", "2024-12-31"],
  holders: {
    period: "2025-09-30",
    rows: [
      { rank: 1, name: "茅台集团", shares: 6.78e8, ratio: 54.0, change: "不变", holder_type: "地方国资" },
      { rank: 2, name: "贵州国资", shares: 1.2e8, ratio: 10.0, change: "不变", holder_type: "地方国资" },
      { rank: 3, name: "茅台中高管", shares: 1.5e6, ratio: 1.2, change: "不变", holder_type: "公司" },
      { rank: 4, name: "股东丁", shares: 5e6, ratio: 4.0, change: "新进", holder_type: "基金" },
      { rank: 5, name: "股东戊", shares: 4e6, ratio: 3.0, change: "增加", holder_type: "基金" },
      { rank: 6, name: "股东己", shares: 3e6, ratio: 2.0, change: null, holder_type: null },
    ],
  },
  free_holders: { period: "2025-09-30", rows: [{ rank: 1, name: "公募一哥", shares: 4e7, ratio: 3.1, change: "新进", holder_type: "基金" }] },
  fetched_at: "2026-12-14T08:00:00Z", cached: false, generated_at: "",
  gaps: ["十大流通股东里有一条没给占比"],
  sources: ["东财 F10 · 板块归属", "东财 F10 · 主营构成", "东财 F10 · 十大股东 / 十大流通股东", "东财个股基本面(股本 / 市值)"],
};

test("单位换算:股本折亿 / 万股,源给的小数占比折百分数;没取到的写「没取到」不写 0", () => {
  assert.equal(sharesText(1.256e9), "12.56 亿股");
  assert.equal(sharesText(5e4), "5.00 万股");
  assert.equal(sharesText(999), "999 股");
  assert.equal(sharesText(null), "没取到");
  assert.equal(ratioText(0.8642), "86.42%");
  assert.equal(ratioText(0), "0.00%", "占比 0 是源给的 0,和没取到分开");
  assert.equal(ratioText(null), "—");
  assert.equal(pctText(1.23), "+1.23%");
  assert.equal(pctText(-0.5), "-0.50%");
  assert.equal(pctText(null), "—");
});

test("给「问 Agent」的几行:概况、板块、主营占比、股东表(超过 5 名截断)、缺口与口径", () => {
  assert.deepEqual(dossierSummary(null), []);
  assert.deepEqual(dossierSummary(RES), [
    "【公司概况】贵州茅台(600519) · 行业 白酒 · 上市 2001-08-27 · 总股本 12.56 亿股 · 流通股本 12.56 亿股 · 总市值 15800.00 亿元 · 流通市值 15800.00 亿元",
    "【概念·板块】(共 2 个)白酒、贵州板块",
    "【主营构成 · 2025-12-31】按产品: 茅台酒 86.42%、系列酒 11.00%; 按地区: 国内 90.00%",
    "【十大股东】 · 2025-09-30 (前 5 名)茅台集团 54.00%、贵州国资 10.00%、茅台中高管 1.20%、股东丁 4.00%、股东戊 3.00% 等 6 名",
    "【十大流通股东】 · 2025-09-30 公募一哥 3.10%",
    "【缺口·档案】十大流通股东里有一条没给占比",
    "【口径·档案】数字是东财 F10 披露原值:主营占比 / 毛利率是源给的小数,股东占比是百分数;只描述已披露的结构,不含买卖建议。",
  ]);
  const bare = dossierSummary({ ...RES, name: null, industry: null, list_date: null, total_shares: null, concepts: [], business: [], holders: { period: null, rows: [] }, free_holders: { period: null, rows: [] }, gaps: [] });
  assert.equal(bare[0], "【公司概况】公司名没取到(600519) · 行业没取到 · 上市日没取到 · 总股本 没取到 · 流通股本 12.56 亿股 · 总市值 15800.00 亿元 · 流通市值 15800.00 亿元");
  assert.deepEqual(bare.slice(1, 4), ["【概念·板块】没取到或为空", "【主营构成】没取到或为空", "【十大股东】没取到或为空"]);
  assert.doesNotMatch(dossierSummary(RES).join("\n"), /目标价|买入|卖出|评级|胜率|建议买入/);
});

test("前端调用:GET /view/stock_dossier?symbol=…(编码),重新取带 refresh=1", async () => {
  const prev = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input) => { urls.push(String(input)); return new Response("{}", { status: 200, headers: { "content-type": "application/json" } }); }) as typeof fetch;
  try { await backend.stockDossier({ symbol: "600519" }); await backend.stockDossier({ symbol: "600519", refresh: true }); } finally { globalThis.fetch = prev; }
  assert.deepEqual(urls, ["/api/view/stock_dossier?symbol=600519", "/api/view/stock_dossier?symbol=600519&refresh=1"]);
});

test("档案卡渲染:板块、主营占比、两张股东表、缺口和来源都看得见;加载 / 报错各说各的", async () => {
  await withRenderer(async (r) => {
    const { DossierView } = await r.load(CARD);
    const html = r.html(DossierView, { data: RES, loading: false, error: "", onRefresh: () => {} });
    const text = textOf(html);
    assert.match(text, /公司档案/);
    assert.match(text, /白酒/);
    assert.match(text, /上市 2001-08-27/);
    assert.match(text, /总股本 12\.56 亿股/);
    assert.match(text, /15800\.00 亿元/);
    assert.match(text, /概念 · 板块\(2\)/);
    assert.match(text, /白酒 贵州板块/s, "板块名是 chip 文本");
    assert.match(text, /主营构成 · 2025-12-31/);
    assert.match(text, /茅台酒 86\.42%/);
    assert.match(text, /按地区/);
    assert.match(text, /十大股东 报告期 2025-09-30 · 占总股本/);
    assert.match(text, /茅台集团 6\.78 亿股 54\.00% 不变/);
    assert.match(text, /十大流通股东 报告期 2025-09-30 · 占流通股本/);
    assert.match(text, /公募一哥/);
    assert.match(text, /没取到的 十大流通股东里有一条没给占比/);
    assert.match(text, /来源:.*东财 F10/);
    assert.match(text, /重新取/);

    const loading = textOf(r.html(DossierView, { data: null, loading: true, error: "", onRefresh: () => {} }));
    assert.match(loading, /正在取公司档案/);
    assert.doesNotMatch(loading, /茅台酒/);
    const failed = textOf(r.html(DossierView, { data: null, loading: false, error: "取数失败", onRefresh: () => {} }));
    assert.match(failed, /取数失败/);
    const bare = textOf(r.html(DossierView, { data: null, loading: false, error: "", onRefresh: () => {} }));
    assert.doesNotMatch(bare, /茅台酒|茅台集团/, "没有数据时不摆空表");
  });
});

test("绝不能出现:档案卡不用红绿涨跌色(它不是行情位);个股页只在 A 股挂档案卡", () => {
  const card = read("components/CompanyDossierCard.tsx");
  assert.doesNotMatch(card, /text-danger|text-success|text-red|text-green|bg-red|bg-green/);
  assert.match(card, /backend\.stockDossier\(\{ symbol, refresh \}\)/);
  assert.match(card, /if \(my !== seq\.current\) return;/, "慢请求回来时已经换了票就丢掉");
  assert.match(card, /不构成投资建议/);
  const page = read("pages/Research.tsx");
  assert.match(page, /\{market === "CN" && <CompanyDossierCard symbol=\{chartSymbol\} onData=\{setDossier\} \/>/);
  assert.match(page, /dossier && dossier\.symbol === chartSymbol \? `\\n\\n公司档案/, "别的票的档案不进上下文");
});
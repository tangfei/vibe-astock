import assert from "node:assert/strict";
import test from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";
import { SPLIT_ORDER, parseBusiness, parseConcepts, parseHolders, parseStockInfo, stockDossier } from "../src/finance/stock_dossier.ts";
import { SPLIT_ORDER as UI_SPLIT_ORDER } from "../../web/src/verticals/finance/lib/stockDossier.ts";

/** 信封形状和 mapper 一致:ev() 的 period / record_key / note,mapper 怎么拼这里就怎么给 */
const CONCEPTS_ENV = {
  status: "ok",
  evidence: [
    { field: "board_membership", value: "白酒", record_key: "BK0475", note: "板块代码=BK0475;当日涨跌=1.23%;龙头=贵州茅台" },
    { field: "board_membership", value: "贵州板块", record_key: "BK0169", note: "板块代码=BK0169;当日涨跌=-%;龙头=" },
    { field: "board_membership_count", value: 2, unit: "个" },
  ],
};

const BIZ_ENV = {
  status: "ok",
  evidence: [
    { field: "main_business_sales_share", value: 0.8642, period: "2025-12-31", record_key: "2025-12-31|按产品|茅台酒", note: "2025年报 按产品:茅台酒" },
    { field: "main_business_revenue", value: 8.6e10, period: "2025-12-31", record_key: "2025-12-31|按产品|茅台酒" },
    { field: "main_business_gross_margin", value: 0.92, period: "2025-12-31", record_key: "2025-12-31|按产品|茅台酒" },
    { field: "main_business_sales_share", value: 0.11, period: "2025-12-31", record_key: "2025-12-31|按产品|系列酒" },
    { field: "main_business_sales_share", value: 0.7, period: "2025-12-31", record_key: "2025-12-31|按地区|国内" },
    { field: "main_business_sales_share", value: 0.9, period: "2024-12-31", record_key: "2024-12-31|按产品|茅台酒" },
  ],
};

const HOLDERS_ENV = {
  status: "ok",
  evidence: [
    { field: "top10_holder_name", value: "茅台集团", period: "2025-09-30", record_key: "2025-09-30|01", note: "十大股东第 01 名;较上期=不变(源原文);股东性质=地方国资" },
    { field: "top10_holder_shares", value: 6.78e8, period: "2025-09-30", record_key: "2025-09-30|01" },
    { field: "top10_holder_ratio", value: 54.0, period: "2025-09-30", record_key: "2025-09-30|01" },
    { field: "top10_holder_name", value: "茅台中高管", period: "2025-09-30", record_key: "2025-09-30|02", note: "十大股东第 02 名;股东性质=公司" },
    { field: "top10_holder_ratio", value: 1.2, period: "2025-09-30", record_key: "2025-09-30|02" },
    { field: "top10_holder_name", value: "旧一期股东", period: "2025-06-30", record_key: "2025-06-30|01", note: "十大股东第 01 名" },
  ],
};

const FREE_ENV = {
  status: "ok",
  evidence: [
    { field: "top10_free_holder_name", value: "公募一哥", period: "2025-09-30", record_key: "2025-09-30|01", note: "十大流通股东第 01 名;较上期=新进(源原文);股东性质=基金" },
    { field: "top10_free_holder_ratio", value: 3.1, period: "2025-09-30", record_key: "2025-09-30|01" },
  ],
};

const INFO_ENV = {
  status: "ok",
  evidence: [
    { field: "total_shares", value: 1.256e9, unit: "股" },
    { field: "float_shares", value: 1.256e9, unit: "股" },
    { field: "market_cap", value: 1.58e12, unit: "元" },
    { field: "float_market_cap", value: 1.58e12, unit: "元" },
    { field: "company_name", value: "贵州茅台", unit: "text" },
    { field: "industry_em", value: "白酒", unit: "text" },
    { field: "list_date", value: "2001-08-27", unit: "text" },
  ],
};

const FAILED = { status: "failed", evidence: [], reason: "HTTP 502" };

test("视图登记进服务层,前后端的口径顺序是同一份", () => {
  assert.ok(listViews().some((v) => v.id === "stock_dossier" && v.label === "公司档案"));
  assert.deepEqual([...UI_SPLIT_ORDER], [...SPLIT_ORDER]);
});

test("板块归属:名字在 value、代码在 record_key,note 里的当日涨跌 / 龙头解析得出来;源的「-」不当 0", () => {
  assert.deepEqual(parseConcepts(CONCEPTS_ENV), [
    { name: "白酒", code: "BK0475", change_pct: 1.23, lead: "贵州茅台" },
    { name: "贵州板块", code: "BK0169", change_pct: null, lead: null },
  ]);
  assert.deepEqual(parseConcepts(FAILED), []);
  assert.deepEqual(parseConcepts(null), []);
});

test("主营构成:只留最新报告期,按产品 → 按行业 → 按地区,口径内占比降序", () => {
  const got = parseBusiness(BIZ_ENV);
  assert.deepEqual(got.periods, ["2025-12-31", "2024-12-31"]);
  assert.deepEqual(got.rows.map((r) => [r.split, r.item, r.share]), [
    ["按产品", "茅台酒", 0.8642],
    ["按产品", "系列酒", 0.11],
    ["按地区", "国内", 0.7],
  ]);
  assert.equal(got.rows[0]!.revenue, 8.6e10);
  assert.equal(got.rows[0]!.gross_margin, 0.92);
  assert.deepEqual(parseBusiness(FAILED), { rows: [], periods: [] });
});

test("股东表:名次排序,较上期 / 股东性质从 note 里读;只留最新报告期;流通表读 free 前缀", () => {
  const got = parseHolders(HOLDERS_ENV, false);
  assert.equal(got.period, "2025-09-30");
  assert.deepEqual(got.rows.map((r) => [r.rank, r.name, r.ratio]), [[1, "茅台集团", 54.0], [2, "茅台中高管", 1.2]]);
  assert.equal(got.rows[0]!.shares, 6.78e8);
  assert.equal(got.rows[0]!.change, "不变");
  assert.equal(got.rows[0]!.holder_type, "地方国资");
  assert.equal(got.rows[1]!.change, null, "note 里没写较上期就是没取到,不编");
  const free = parseHolders(FREE_ENV, true);
  assert.deepEqual(free.rows.map((r) => [r.rank, r.name, r.change]), [[1, "公募一哥", "新进"]]);
  assert.deepEqual(parseHolders(HOLDERS_ENV, true), { period: null, rows: [] }, "前缀不对 = 这张表没数据");
  assert.deepEqual(parseHolders(FAILED, false), { period: null, rows: [] });
});

test("股本结构:数值与文本证据各归各位;failed 信封全 null,不写 0;紧凑上市日补连字符", () => {
  assert.deepEqual(parseStockInfo(INFO_ENV), {
    name: "贵州茅台", industry: "白酒", list_date: "2001-08-27",
    total_shares: 1.256e9, float_shares: 1.256e9, market_cap: 1.58e12, float_market_cap: 1.58e12,
  });
  const compact = { ...INFO_ENV, evidence: INFO_ENV.evidence.map((e) => e.field === "list_date" ? { ...e, value: "20010827" } : e) };
  assert.equal(parseStockInfo(compact).list_date, "2001-08-27", "东财给 20010827,界面要 2001-08-27");
  assert.deepEqual(parseStockInfo(FAILED), { name: null, industry: null, list_date: null, total_shares: null, float_shares: null, market_cap: null, float_market_cap: null });
});

test("入参:只认 A 股 6 位代码;refresh 只认 1(取数之前就把坏输入挡掉)", async () => {
  const signal = new AbortController().signal;
  const ctx = {} as ServiceContext;
  for (const bad of ["AAPL", "00700", "60051", "600519.SZ", ""]) {
    await assert.rejects(stockDossier(ctx, { symbol: bad }, signal), (e: unknown) => e instanceof ServiceError && e.code === "bad_query" && /A 股/.test(e.message));
  }
  await assert.rejects(stockDossier(ctx, { symbol: "600519", refresh: "yes" }, signal), (e: unknown) => e instanceof ServiceError && e.code === "bad_query" && /refresh/.test(e.message));
});
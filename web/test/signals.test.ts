// 产业信号温度计(台系月营收 / 大宗原材料 / DRAM 现货)的信封解析与视图渲染。
// 夹具按 12-11 spark 实测信封抄形状(note 里的半角标点照源站);口径:取不到给 null /「—」不给 0、
// 护栏原文透传、失败逐项给原因 —— 三件都在下面的断言里。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import type { Envelope, Evidence } from "../src/verticals/finance/lib/backend.ts";
import {
  commodityFromEnvelope, dramFromEnvelope, fmtNum, fmtPct, guardItems, itemErrors, twRevenueFromEnvelope,
} from "../src/verticals/finance/lib/signals.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const PANELS = "/src/verticals/finance/components/signals/ThermoPanels.tsx";

const GUARD_TW = "读法:环比连增=实体爬坡;台光环比转负=第一警讯;台光同时供英伟达链与 AWS Trainium,必须与金像电差分后才能归因";
const GUARD_CH = "读法:期货价是全市场定价不是本公司采购价;传导到毛利有季度级滞后并被长约与套保平滑;单日波动是噪音,看 30 日方向;工业硅需求由光伏主导,对半导体是弱信号";
const GUARD_DRAM = "读法:序列来自社区转录的 DRAMeXchange 存档,不是官方一手(可能有转录误差与停更);DRAM 现货是 HBM 的影子指标(产能排挤联动),不是 HBM 价格——HBM 走年度长约无公开现货价";

function ev(field: string, value: number | string | null, opts: { rk?: string; period?: string; unit?: string; currency?: string; note?: string } = {}): Evidence {
  return {
    id: `${field}|${opts.rk ?? ""}`, symbol: "MARKET", market: "CN", field, value,
    unit: opts.unit ?? "", currency: opts.currency ?? "n/a", period: opts.period ?? "",
    as_of: "2026-12-11", source: "probe", endpoint: "probe", fetched_at: "2026-12-11T03:41:22+00:00",
    adjustment: "", raw_ref: null,
    ...(opts.rk ? { record_key: opts.rk } : {}),
    ...(opts.note ? { note: opts.note } : {}),
  };
}

function mkEnv(evidence: Evidence[], extra: Record<string, unknown>, status = "ok", reason?: string): Envelope {
  return {
    script: "probe", symbol: "MARKET", market: "CN", status,
    fetched_at: "2026-12-11T03:41:22+00:00", primary_source: null, used_sources: [],
    evidence, extra, errors: [], missing: [],
    ...(reason ? { reason } : {}),
  } as Envelope;
}

/* ────────────────────────── 夹具(照实测形状) ────────────────────────── */

const PER_TW = "2026-11-01..2026-11-30";
const NAME_2383 = "台光电子·CCL(M8/M9;英伟达链 + AWS Trainium 独供)";
const NAME_2368 = "金像电·PCB(ASIC / Trainium 侧)";

function twFixture(withDifferential = true): Envelope {
  const evidence: Evidence[] = [
    ev("tw_monthly_revenue", 265.12, { rk: "2383", period: PER_TW, unit: "亿新台币", currency: "TWD", note: `name=${NAME_2383};period=2026-11;lag_months=1;stale=False;mom_seq_pct=[4.9, 6.9, 13.7, 8.3];${GUARD_TW}` }),
    ev("tw_monthly_revenue_mom_pct", 8.3, { rk: "2383", period: PER_TW, unit: "%", note: `name=${NAME_2383};环比上月;${GUARD_TW}` }),
    ev("tw_monthly_revenue_yoy_pct", 226.1, { rk: "2383", period: PER_TW, unit: "%" }),
    ev("tw_monthly_revenue_cum_yoy_pct", 124.7, { rk: "2383", period: PER_TW, unit: "%" }),
    ev("tw_monthly_revenue", 93.69, { rk: "2368", period: PER_TW, unit: "亿新台币", currency: "TWD", note: `name=${NAME_2368};period=2026-11;lag_months=1;stale=False;mom_seq_pct=[3.7, -10.2, 6.4, -5.5];${GUARD_TW}` }),
    ev("tw_monthly_revenue_mom_pct", -5.5, { rk: "2368", period: PER_TW, unit: "%" }),
    ev("tw_chain_differential", "台光环比增而金像电平 / 负:更像英伟达链在拉", { rk: "2383x2368", period: PER_TW, unit: "text", note: `ccl_2383_mom_pct=8.3;pcb_2368_mom_pct=-5.5;period_2368=2026-11;raw_ref_2368=raw/x.json;${GUARD_TW}` }),
  ];
  const extra: Record<string, unknown> = { guard: GUARD_TW, errors: [], stale: [], missing_metrics: [] };
  if (withDifferential) extra.differential = { ccl_2383_mom_pct: 8.3, pcb_2368_mom_pct: -5.5, reading: "台光环比增而金像电平 / 负:更像英伟达链在拉", raw_ref_2383: "raw/a.json", raw_ref_2368: "raw/b.json" };
  return mkEnv(evidence, extra);
}

const CU_NOTE = `沪铜(CU0)连续合约收盘;用途:PCB 铜箔 / 铜缆 / 液冷管路 / 电力电缆;资料期 2026-12-10(距今 1 天,序列 120 点 2026-06-17..2026-12-10);${GUARD_CH}`;
const AL_NOTE = `沪铝(AL0)连续合约收盘;用途:液冷散热器 / 机箱 / 结构件;资料期 2026-12-10(距今 1 天,序列 120 点 2026-06-17..2026-12-10);${GUARD_CH}`;
const SI_NOTE = `工业硅(SI0)连续合约收盘;用途:硅基半导体源头;资料期 2026-10-26(距今 45 天,序列 120 点 2026-05-19..2026-10-26);⚠️ 资料已陈旧 45 天,不代表当前价;已丢弃不合法行 2 条(日期或价格不合格);${GUARD_CH}`;

function commodityFixture(): Envelope {
  return mkEnv(
    [
      ev("commodity_futures_close", 93950, { rk: "CU0", period: "2026-12-10", unit: "元/吨", currency: "CNY", note: CU_NOTE }),
      ev("commodity_futures_chg1_pct", 0.21, { rk: "CU0", period: "2026-12-10", unit: "%", note: `沪铜 较上一数据点涨跌:2026-12-10 对比基点 2026-12-09(实际间隔 1 自然日);${GUARD_CH}` }),
      ev("commodity_futures_chg7_pct", -0.78, { rk: "CU0", period: "2026-12-10", unit: "%" }),
      ev("commodity_futures_close", 19710, { rk: "AL0", period: "2026-12-10", unit: "元/吨", currency: "CNY", note: AL_NOTE }),
      ev("commodity_futures_close", 10500, { rk: "SI0", period: "2026-10-26", unit: "元/吨", currency: "CNY", note: SI_NOTE }),
    ],
    {
      source: "sina_futures(akshare)", errors: ["NI0: 连接超时"], stale: ["SI0"],
      skipped_windows: { AL0: [{ window_days: 7, basis_date: "2026-11-12", actual_gap_days: 28 }] },
      guard: GUARD_CH, degraded: "部分品种失败:NI0: 连接超时;资料陈旧:SI0",
    },
    "partial",
  );
}

const NAND_NOTE = `NAND_TLC 现货均价(规格未在数据中标明(以社区仓 README 为准);社区仓 nlee756525);资料期 2026-11-30(距今 11 天,序列 31 点 2026-04-27..2026-11-30);${GUARD_DRAM}`;

function dramFixture(): Envelope {
  return mkEnv(
    [
      ev("dram_spot_avg", 12.659, { rk: "NAND_TLC", period: "2026-11-30", unit: "美元/颗", currency: "USD", note: NAND_NOTE }),
      ev("dram_spot_chg1_pct", -8.17, { rk: "NAND_TLC", period: "2026-11-30", unit: "%", note: `NAND_TLC 较上一数据点涨跌:2026-11-30 对比基点 2026-11-23(实际间隔 7 自然日);${GUARD_DRAM}` }),
    ],
    {
      source: "github-community(DRAMeXchange 转录)",
      errors: ["DDR5: TimeoutError: The read operation timed out", "DDR4: HTTPError: HTTP Error 404: Not Found"],
      stale: [], skipped_windows: {}, guard: GUARD_DRAM,
      degraded: "部分品类失败:DDR5: TimeoutError: The read operation timed out; DDR4: HTTPError: HTTP Error 404: Not Found",
    },
    "partial",
  );
}

/* ────────────────────────── 解析:台系月营收 ────────────────────────── */

test("台系解析:名字里的分号不误切;营收 / 环比 / 同比 / 近4月序列各归各位", () => {
  const d = twRevenueFromEnvelope(twFixture());
  assert.equal(d.status, "ok");
  assert.equal(d.companies.length, 2);
  const a = d.companies.find((c) => c.ticker === "2383")!;
  assert.equal(a.name, NAME_2383, "name 里带 (M8/M9;…) 的分号,锚定 period= 取头才不切坏");
  assert.equal(a.period, "2026-11");
  assert.equal(a.revenue, 265.12);
  assert.equal(a.unit, "亿新台币");
  assert.equal(a.momPct, 8.3);
  assert.equal(a.yoyPct, 226.1);
  assert.equal(a.cumYoyPct, 124.7);
  assert.deepEqual(a.momSeq, [4.9, 6.9, 13.7, 8.3]);
  assert.equal(a.lagMonths, 1);
  assert.equal(a.stale, false);
  const b = d.companies.find((c) => c.ticker === "2368")!;
  assert.equal(b.momPct, -5.5);
  assert.deepEqual(b.momSeq, [3.7, -10.2, 6.4, -5.5]);
  assert.deepEqual(d.staleTickers, []);
});

test("台系差分:优先 extra.differential;没给就从 2383x2368 证据行兜底", () => {
  const d1 = twRevenueFromEnvelope(twFixture());
  assert.equal(d1.differential?.reading, "台光环比增而金像电平 / 负:更像英伟达链在拉");
  assert.equal(d1.differential?.cclMomPct, 8.3);
  assert.equal(d1.differential?.pcbMomPct, -5.5);
  const d2 = twRevenueFromEnvelope(twFixture(false));
  assert.equal(d2.differential?.reading, "台光环比增而金像电平 / 负:更像英伟达链在拉");
  assert.equal(d2.differential?.cclMomPct, 8.3);
  assert.equal(d2.differential?.pcbMomPct, -5.5);
  // 差分证据行也没有 → null(不编一句话)
  const d3 = twRevenueFromEnvelope(mkEnv([], { guard: GUARD_TW }));
  assert.equal(d3.differential, null);
});

test("台系缺失:空串 / 缺证据都是 null 不是 0;陈旧与缺读数照实列出", () => {
  const d = twRevenueFromEnvelope(mkEnv(
    [ev("tw_monthly_revenue", "", { rk: "6274", period: PER_TW, unit: "亿新台币", note: `name=台燿·CCL(交换机料);period=2026-11;lag_months=2;stale=True;mom_seq_pct=None;${GUARD_TW}` })],
    { guard: GUARD_TW, errors: [{ ticker: "6274", error: "IndustryError: 无月营收数据" }], stale: ["6274"], missing_metrics: ["6274: mom_pct 缺失"], differential: null },
  ));
  const c = d.companies[0]!;
  assert.equal(c.revenue, null, "空串 → null");
  assert.equal(c.momPct, null, "没有该证据 → null");
  assert.deepEqual(c.momSeq, [], "mom_seq_pct=None → 空序列");
  assert.equal(c.stale, true);
  assert.equal(c.lagMonths, 2);
  assert.deepEqual(d.staleTickers, ["6274"]);
  assert.deepEqual(d.missingMetrics, ["6274: mom_pct 缺失"]);
  assert.deepEqual(d.errors, ["6274: IndustryError: 无月营收数据"], "台系的 {ticker, error} 字典形状折成一行,哪家失败上屏");
});

/* ────────────────────────── 解析:大宗 / DRAM ────────────────────────── */

test("大宗解析:品种名 / 用途 / 资料期三件 / 涨跌 / 跳过窗口 / 陈旧与丢弃行", () => {
  const d = commodityFromEnvelope(commodityFixture());
  assert.equal(d.status, "partial");
  assert.equal(d.items.length, 3, "NI0 只有失败原因、没有收盘证据 → 不成卡");
  assert.equal(d.source, "sina_futures(akshare)");
  const cu = d.items.find((i) => i.key === "CU0")!;
  assert.equal(cu.name, "沪铜");
  assert.equal(cu.detail, "PCB 铜箔 / 铜缆 / 液冷管路 / 电力电缆");
  assert.equal(cu.price, 93950);
  assert.equal(cu.unit, "元/吨");
  assert.equal(cu.date, "2026-12-10");
  assert.equal(cu.ageDays, 1);
  assert.equal(cu.points, 120);
  assert.equal(cu.spanFrom, "2026-06-17");
  assert.equal(cu.spanTo, "2026-12-10");
  assert.equal(cu.chg1, 0.21);
  assert.equal(cu.chg7, -0.78);
  assert.equal(cu.chg30, null);
  assert.equal(cu.stale, false);
  const al = d.items.find((i) => i.key === "AL0")!;
  assert.deepEqual(al.skipped, ["约 7 日涨跌未生成：最近可用基点 2026-11-12 距今 28 天，超出窗口不配叫该周期"]);
  const si = d.items.find((i) => i.key === "SI0")!;
  assert.equal(si.stale, true, "note 带「资料已陈旧」且 extra.stale 列了 SI0");
  assert.equal(si.droppedRows, 2);
  assert.deepEqual(d.staleKeys, ["SI0"]);
  assert.equal(d.degraded, "部分品种失败:NI0: 连接超时;资料陈旧:SI0");
  assert.deepEqual(d.errors, ["NI0: 连接超时"]);
});

test("DRAM 解析:规格说明 / 社区仓 / 三位小数价格;失败按「品类: 原因」归位", () => {
  const d = dramFromEnvelope(dramFixture());
  assert.equal(d.status, "partial");
  assert.equal(d.items.length, 1);
  const n = d.items[0]!;
  assert.equal(n.key, "NAND_TLC");
  assert.equal(n.name, "NAND_TLC");
  assert.equal(n.detail, "规格未在数据中标明(以社区仓 README 为准)");
  assert.equal(n.repo, "nlee756525");
  assert.equal(n.price, 12.659);
  assert.equal(n.unit, "美元/颗");
  assert.equal(n.date, "2026-11-30");
  assert.equal(n.ageDays, 11);
  assert.equal(n.points, 31);
  assert.equal(n.chg1, -8.17);
  const errs = itemErrors(d.errors);
  assert.deepEqual(errs.map((e) => e.key), ["DDR5", "DDR4"]);
  assert.equal(errs[0]!.msg, "TimeoutError: The read operation timed out");
  assert.equal(errs[1]!.msg, "HTTPError: HTTP Error 404: Not Found");
  // 归不了位的 → key 空串(视图走文字行)
  assert.deepEqual(itemErrors(["整个源挂了"]), [{ key: "", msg: "整个源挂了" }]);
});

/* ────────────────────────── 展示 helper ────────────────────────── */

test("fmtPct / fmtNum / guardItems:取不到给「—」;护栏拆条不改词", () => {
  assert.equal(fmtPct(null), "—");
  assert.equal(fmtPct(8.3), "+8.30%");
  assert.equal(fmtPct(-5.5), "-5.50%");
  assert.equal(fmtPct(0), "0.00%");
  assert.equal(fmtNum(null), "—");
  assert.equal(fmtNum(93950, 0), "93,950");
  assert.equal(fmtNum(265.12), "265.12");
  assert.equal(fmtNum(12.659, 3), "12.659");
  assert.deepEqual(guardItems(GUARD_TW), ["环比连增=实体爬坡", "台光环比转负=第一警讯", "台光同时供英伟达链与 AWS Trainium,必须与金像电差分后才能归因"]);
  assert.deepEqual(guardItems(""), []);
});

/* ────────────────────────── 视图渲染 ────────────────────────── */

test("台系视图:表行给出名字 / 营收 / 资料月;差分盒;护栏原文上屏", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PANELS);
    const data = twRevenueFromEnvelope(twFixture());
    const html = r.html(() => createElement(mod.TwRevenueView, { data, gap: null, loading: false }), {});
    const t = textOf(html);
    assert.match(t, /台光电子·CCL\(M8\/M9;英伟达链 \+ AWS Trainium 独供\)/);
    assert.match(t, /2383/);
    assert.match(t, /265\.12/);
    assert.match(t, /亿新台币/);
    assert.match(t, /2026-11/);
    assert.match(t, /\+8\.30%/);
    assert.match(t, /-5\.50%/);
    assert.match(t, /4\.9 → 6\.9 → 13\.7 → 8\.3/);
    assert.match(t, /台光 vs 金像电（差分）/);
    assert.match(t, /台光环比增而金像电平 \/ 负:更像英伟达链在拉/);
    assert.match(t, /怎么读这组数/);
    assert.match(t, /环比连增=实体爬坡/);
    assert.match(t, /必须与金像电差分后才能归因/);
  });
});

test("台系视图:失败给原因不编表;请求层失败给 gap;加载中不装死", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PANELS);
    const failed = twRevenueFromEnvelope(mkEnv([], { guard: GUARD_TW, errors: [], stale: [], missing_metrics: [] }, "failed", "FinMind 连不上(超时)"));
    const t1 = textOf(r.html(() => createElement(mod.TwRevenueView, { data: failed, gap: null, loading: false }), {}));
    assert.match(t1, /没取到：FinMind 连不上\(超时\)/);
    assert.ok(!t1.includes("265.12"), "失败就不该有数");
    const t2 = textOf(r.html(() => createElement(mod.TwRevenueView, { data: null, gap: "连接超时", loading: false }), {}));
    assert.match(t2, /没取到：连接超时/);
    const t3 = textOf(r.html(() => createElement(mod.TwRevenueView, { data: null, gap: null, loading: true }), {}));
    assert.match(t3, /正在取…/);
  });
});

test("全灭态:原因写在顶层 errors[](record_error 对象形状)→ 三个视图都给真原因,不再是「取数层没有给出原因」", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PANELS);
    // 取数层全灭时 source 直接 raise → fetch_endpoint 的 except 把原因写进顶层 errors[](对象),extra 里没人写 reason / degraded
    const failedEnv = (endpoint: string, error: string): Envelope => ({
      ...mkEnv([], { traceback_tail: "Traceback (most recent call last): …" }, "failed"),
      errors: [{ source: "sina_futures", endpoint, error, at: "2026-12-11T03:41:22+00:00" }],
    }) as Envelope;
    const t1 = textOf(r.html(() => createElement(mod.CommodityView, { data: commodityFromEnvelope(failedEnv("cn_commodity_futures", "CommodityError: 期货温度计全部失败: CU0: TimeoutError; SN0: HTTP Error 404")), gap: null, loading: false }), {}));
    assert.match(t1, /期货温度计全部失败: CU0: TimeoutError/);
    assert.ok(!t1.includes("取数层没有给出原因"));
    const t2 = textOf(r.html(() => createElement(mod.DramView, { data: dramFromEnvelope(failedEnv("dram_spot_thermo", "CommodityError: DRAM 温度计全部失败: DDR5: TimeoutError")), gap: null, loading: false }), {}));
    assert.match(t2, /DRAM 温度计全部失败: DDR5: TimeoutError/);
    assert.ok(!t2.includes("取数层没有给出原因"));
    const t3 = textOf(r.html(() => createElement(mod.TwRevenueView, { data: twRevenueFromEnvelope(failedEnv("tw_monthly_revenue", "IndustryError: 台系月营收全部失败: FinMind 连不上(超时)")), gap: null, loading: false }), {}));
    assert.match(t3, /台系月营收全部失败: FinMind 连不上\(超时\)/);
    assert.ok(!t3.includes("取数层没有给出原因"));
  });
});

test("台系视图:某家失败是 {ticker, error} 字典形状 → 哪家失败 + 原因上屏,不再静默少一行", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PANELS);
    const base = twFixture();
    const env = { ...base, extra: { ...(base.extra as Record<string, unknown>), errors: [{ ticker: "6274", error: "IndustryError: FinMind HTTP 402(配额 / 限流):Payment Required" }] } } as Envelope;
    const d = twRevenueFromEnvelope(env);
    assert.deepEqual(d.errors, ["6274: IndustryError: FinMind HTTP 402(配额 / 限流):Payment Required"]);
    const t = textOf(r.html(() => createElement(mod.TwRevenueView, { data: d, gap: null, loading: false }), {}));
    assert.match(t, /6274: IndustryError: FinMind HTTP 402/, "失败的是台燿(6274),上屏点名到它");
    assert.match(t, /台光电子·CCL/, "其余取到的公司照常在表里");
  });
});

test("大宗视图:价格卡 / 用途 / 资料期 / 跳过窗口 / 陈旧与丢弃行 / 失败原因都在屏上", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PANELS);
    const data = commodityFromEnvelope(commodityFixture());
    const t = textOf(r.html(() => createElement(mod.CommodityView, { data, gap: null, loading: false }), {}));
    assert.match(t, /沪铜\(CU0\)/);
    assert.match(t, /93,950/);
    assert.match(t, /元\/吨/);
    assert.match(t, /用途：PCB 铜箔 \/ 铜缆 \/ 液冷管路 \/ 电力电缆/);
    assert.match(t, /较上一数据点 \+0\.21%/);
    assert.match(t, /约 7 日 -0\.78%/);
    assert.match(t, /约 30 日 —/, "缺的窗口给「—」不给 0%");
    assert.match(t, /资料期 2026-12-10（距今 1 天） · 序列 120 点 2026-06-17\.\.2026-12-10/);
    assert.match(t, /约 7 日涨跌未生成：最近可用基点 2026-11-12 距今 28 天/);
    assert.match(t, /资料已陈旧/);
    assert.match(t, /已丢弃不合法行 2 条/);
    assert.match(t, /部分品种失败:NI0: 连接超时;资料陈旧:SI0/);
    assert.match(t, /单日波动是噪音,看 30 日方向/, "护栏原文");
  });
});

test("DRAM 视图:成功品类给价;DDR5 / DDR4 失败逐项给原因卡,不显示成 0", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PANELS);
    const data = dramFromEnvelope(dramFixture());
    const t = textOf(r.html(() => createElement(mod.DramView, { data, gap: null, loading: false }), {}));
    assert.match(t, /NAND_TLC/);
    assert.match(t, /12\.659/);
    assert.match(t, /美元\/颗/);
    assert.match(t, /规格未在数据中标明\(以社区仓 README 为准\) · 社区仓 nlee756525/);
    assert.match(t, /DDR5/);
    assert.match(t, /本轮抓取失败：TimeoutError: The read operation timed out/);
    assert.match(t, /DDR4/);
    assert.match(t, /本轮抓取失败：HTTPError: HTTP Error 404: Not Found/);
    assert.match(t, /失败就是失败，不显示成 0。/);
    assert.match(t, /影子指标/, "护栏原文上屏");
    assert.match(t, /不是 HBM 价格/);
  });
});
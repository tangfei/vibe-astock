// 量化研究 MVP 的 web 层:页面壳(分页 + 缺省回落)、拥挤与趋同、资金与杠杆动向、风格检测、方向读数卡。
// 夹具按 quant/viewTypes.ts 的钉死契约造(与 orchestrator 兄弟实现同构);SSR 首屏跑不了 effect,
// 所以取数中的样子断言「加载中…」文字,取到以后的样子把数据当 props 传给 CrowdingView / FlowView,
// 请求构造单独钉在 backend.shortlineView / backend.tpoProfile 这一层(照 index_contrib.test.ts 的做法)。
// 方向读数(条件命中率,calc/SPEC.md §2e)与结构读数同屏:面板头声明点名方向读数,不藏数字。
// 🔴 只断言用户看得到的内容,不断言源码文字。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { DIRECTION_BENCHMARK } from "../src/verticals/finance/lib/direction.ts";
import type { DirectionRead } from "../src/verticals/finance/components/DirectionReadCard.ts";
import type { CrowdingResult, FlowsResult, StyleResult } from "../src/verticals/finance/quant/viewTypes.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const QDIR = "/src/verticals/finance/quant";
const PAGE = "/src/verticals/finance/pages/Quant.tsx";

/* ────────────────────────── 夹具(照钉死契约的形状与后端线上单位:
      readings 的键 / 标签 / 单位 / kind 照 orchestrator quant/crowding.ts 的 READING_DEFS;
      percentile / share_percentile 上线是 0~1(口径同 history.ts);pool.share 上线是 0~100 百分数(信封单位 %);
      lhb.net_buy 上线是元(后端已把信封万元 ×1e4)、change_pct 是当日涨跌幅 %(信封没给 = null);
      excess 两行是国证2000 / 中证1000 对沪深300,单位百分点。取不到的照写原因,不造数) ────────────────────────── */

const CROWDING: CrowdingResult = {
  date: "2026-12-10", available: true, reason: null,
  readings: [
    { key: "top10_share", label: "前 10% 只数成交额占比", value: 41.2, unit: "%", kind: "pct", percentile: 0.72, sample_days: 96, sample_note: null, formula: "成交额前 10% 只数(向上取整)的成交额 ÷ 全市场成交额 × 100;分母同前 1%;来源:通达信盘后包(quant_market_crowding)" },
    { key: "hhi", label: "成交额 HHI", value: 0.0031, unit: "小数", kind: "score", percentile: 0.71, sample_days: 96, sample_note: null, formula: "Σ(个股成交额 ÷ 全市场成交额)²,赫芬达尔指数,无量纲;来源:通达信盘后包(quant_market_crowding)" },
    { key: "effective_n", label: "有效成交只数", value: 2350, unit: "只", kind: "count", percentile: null, sample_days: 12, sample_note: "样本不足(N=12):分位从上线日按快照累计", formula: "= 1 ÷ HHI,等价于多少只成交额相同的股票;视图直读端点值不换算;来源:通达信盘后包(quant_market_crowding)" },
    { key: "gini", label: "成交额基尼系数", value: 0.6123, unit: "小数", kind: "score", percentile: 0.55, sample_days: 96, sample_note: null, formula: "按成交额升序的基尼系数(0~1,升序公式),无量纲;来源:通达信盘后包(quant_market_crowding)" },
    { key: "leadership_spread", label: "龙头领先度", value: null, unit: "个百分点", kind: "pct", percentile: null, sample_days: 0, sample_note: "样本不足(N=0):分位从上线日按快照累计", formula: "成交额前十分位的加权涨跌幅 − 其余行涨跌幅中位数,单位百分点;来源:通达信盘后包(quant_market_crowding)" },
  ],
  style: {
    pool: { available: true, reason: null, share: 18.7, share_percentile: 0.64, sample_days: 96, sample_note: null, index_name: "国证2000" },
    excess: [
      { code: "sz399303", name: "国证2000", available: true, reason: null, excess: { d20: 3.2, d60: -1.4, d120: null }, window_note: "120 日窗口:日期对齐后公共交易日不够(需 121 个,只有 90 个),没算" },
      { code: "sh000852", name: "中证1000", available: false, reason: "基准(sh000300)日 K 没取到,超额收益没算", excess: { d20: null, d60: null, d120: null }, window_note: null },
    ],
    benchmark: "sh000300",
  },
  gaps: ["高换手占比:通达信盘后包没有换手率字段,逐股 baostock 全市场太慢,列为缺口不造数"],
  summary: "成交额集中度中位,风格池分位偏高",
  note: "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);拥挤是风险状态描述,不等于价格一定反转;历史频率读数,不是买卖建议",
  timeliness: "通达信盘后包,一个交易日收盘后一套",
  source: "通达信盘后包",
  generated_at: "2026-12-10T10:00:00.000Z",
};

const FLOWS: FlowsResult = {
  date: "2026-12-10", available: true, reason: null,
  margin: {
    available: true, reason: null, data_date: "2026-12-09",
    latest: { rzrqye: 1.82e12, rzye: 1.79e12, rqye: 3.1e10, rzjme: 2.4e10, rzye_float_pct: 2.31 },
    rzjme_5d: 8.6e10, rzjme_20d: 2.1e11,
    float_pct_percentile: 0.71, float_pct_sample_days: 96, float_pct_sample_note: null,
    series_days: 96,
  },
  lhb: {
    available: true, reason: null, date: "2026-12-10", count: 48,
    top: [
      { code: "600001", name: "甲股", net_buy: 3.2e8, change_pct: 12.4, reason: "日涨幅偏离值" },
      { code: "000002", name: "乙股", net_buy: -1.5e8, change_pct: null, reason: "三日涨幅偏离值" },
    ],
    inst_note: "机构席位出现在买方 3 次",
  },
  etf: {
    available: true, reason: null, date: "2026-12-10", prev_date: "2026-12-09",
    rows: [
      { code: "510300", name: "沪深300ETF", shares_10k: 320000, prev_shares_10k: 300000, change_pct: 6.67 },
      { code: "588000", name: "科创50ETF", shares_10k: 900000, prev_shares_10k: 850000, change_pct: 5.88 },
      { code: "512880", name: "证券ETF", shares_10k: 150000, prev_shares_10k: 160000, change_pct: -6.25 },
    ],
    excluded: [{ code: "510310", name: "沪深300ETF增强", reason: "份额数据缺失" }],
    coverage: 0.94,
    sz: { available: true, reason: null, count: 210, note: "深市快照为交易所份额公告口径" },
  },
  gaps: ["深市 ETF 份额快照 2026-12-10 没取到"],
  summary: "两融余额小幅上升,ETF 份额变化集中在宽基",
  note: "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);三块各自标注数据日:两融 T+1 发布、龙虎榜与 ETF 份额 T 日盘后;取不到的块写明原因,不填 0。只描述已发生的资金与杠杆现象;历史频率读数,不是买卖建议。",
  timeliness: "两融 T+1,龙虎榜与 ETF 份额为盘后当日",
  source: "交易所盘后披露",
  generated_at: "2026-12-10T10:30:00.000Z",
};

/** 风格检测夹具:与 orchestrator quant/style.ts + sources/quant_style.py 同构 —— 池三指数、窗口 20/60/120、
 *  公共交易日 96 天(120 日窗口不够,照实留空 + 原因);sz399303 单风格失败不连累;单位:ret_pct %、spread_pp 百分点 */
const STYLE: StyleResult = {
  date: "2026-12-10", available: true, reason: null,
  benchmark: { code: "sh000300", name: "沪深300" },
  windows: [20, 60, 120], common_days: 96, settled: true,
  rows: [
    { code: "sh000905", name: "中证500", available: true, reason: null, as_of: "2026-12-10",
      windows: [
        { window: 20, ret_pct: 6.42, spread_pp: 3.18, note: null },
        { window: 60, ret_pct: -2.5, spread_pp: -1.4, note: null },
        { window: 120, ret_pct: null, spread_pp: null, note: "日期对齐后公共交易日只有 96 个(窗口 120 需要 121 个)" },
      ] },
    { code: "sh000852", name: "中证1000", available: true, reason: null, as_of: "2026-12-10",
      windows: [
        { window: 20, ret_pct: 9.25, spread_pp: 6.01, note: null },
        { window: 60, ret_pct: 4.0, spread_pp: 5.1, note: null },
        { window: 120, ret_pct: null, spread_pp: null, note: "日期对齐后公共交易日只有 96 个(窗口 120 需要 121 个)" },
      ] },
    { code: "sz399303", name: "国证2000", available: false, reason: "腾讯日 K 没取到", as_of: null,
      windows: [
        { window: 20, ret_pct: null, spread_pp: null, note: "腾讯日 K 没取到" },
        { window: 60, ret_pct: null, spread_pp: null, note: "腾讯日 K 没取到" },
        { window: 120, ret_pct: null, spread_pp: null, note: "腾讯日 K 没取到" },
      ] },
  ],
  gaps: ["指数日 K 只有价格维度:成交额 / 换手率的风格口径是缺口,不造数"],
  summary: "小盘风格超额为正,中证1000 领先",
  note: "风格窗口收益与超额是历史价格事实,不是信号:超额 = 风格窗口收益 − 基准同窗口收益(百分点);窗口收益是事后事实,对齐公共日不够的窗口如实留空;不写成买卖建议或择时",
  timeliness: "腾讯指数日 K,一个交易日收盘后一套",
  source: "腾讯指数日 K + calc.style",
  generated_at: "2026-12-10T10:00:00.000Z",
};

/** 方向读数夹具:与 orchestrator test/tpo.test.ts 的 DIRECTION 同构(tpo_profile 端点 direction 键,details 已摊平)。
 *  四个条件两个满足、一个样本不足报空 —— 样本不足照写「(不足 N 报空)」,不拿小样本冒充概率 */
const DIRECTION: DirectionRead = {
  status: "ok",
  conditions: [
    { key: "above_ma20", label: "收盘在 20 日均线上方", state: true, samples: 40, up_count: 24, up_rate: 0.6 },
    { key: "breakout_20", label: "收盘创前 20 日新高", state: false, samples: 12, up_count: null, up_rate: null },
    { key: "three_up", label: "连续三根收涨", state: true, samples: 31, up_count: 16, up_rate: 0.5161290322580645 },
    { key: "upper_third", label: "收盘在当日区间上三分之一", state: false, samples: 0, up_count: null, up_rate: null },
  ],
  lookback: 120, min_samples: 30, bars: 160, first_date: "2026-04-13", last_date: "2026-10-09",
};

/* ────────────────────────── 页面壳 ────────────────────────── */

test("页面壳:量化研究分页,缺省与不认识的 :tab 都回落拥挤与趋同", async () => {
  await withRenderer(async (r) => {
    const { Quant } = await r.load(PAGE);
    const { MemoryRouter, Routes, Route } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const render = (entry: string) => {
      const html = r.html(() => createElement(MemoryRouter, { initialEntries: [entry] },
        createElement(AiPageProvider, null,
          createElement(Routes, null,
            createElement(Route, { path: "/quant", element: createElement(Quant) }),
            createElement(Route, { path: "/quant/:tab", element: createElement(Quant) })))), {});
      return { t: textOf(html), html };
    };
    const def = render("/quant");
    assert.match(def.t, /量化研究/);
    assert.match(def.t, /拥挤与趋同/);
    assert.match(def.t, /资金与杠杆动向/);
    assert.match(def.t, /条件命中率方向读数/, "页头副标题带着口径声明(结构读数 + 方向读数)");
    assert.match(def.t, /因子检验/);
    assert.match(def.t, /风格检测/, "分页条摆着四个分页");
    assert.match(def.t, /刷新/);
    assert.match(def.t, /拥挤与趋同加载中…/, "缺省回落拥挤与趋同");
    assert.doesNotMatch(def.t, /资金与杠杆动向加载中…/);
    assert.equal((def.html.match(/aria-pressed="true"/g) ?? []).length, 1, "只有一个分页标着选中");

    const flows = render("/quant/flows");
    assert.match(flows.t, /资金与杠杆动向加载中…/);
    assert.doesNotMatch(flows.t, /拥挤与趋同加载中…/);
    assert.match(flows.t, /三榜数据日不同/);

    const style = render("/quant/style");
    assert.match(style.t, /风格检测加载中…/);
    assert.doesNotMatch(style.t, /拥挤与趋同加载中…/);
    assert.match(style.t, /历史价格事实,不是信号、不荐股/, "风格检测副标题带着口径声明");
    assert.equal((style.html.match(/aria-pressed="true"/g) ?? []).length, 1, "风格检测分页标着选中");

    const unknown = render("/quant/nope");
    assert.match(unknown.t, /拥挤与趋同加载中…/, "不认识的 tab 回落拥挤与趋同");
  });
});

test("分页首屏:取数中照实说「加载中…」,不摆假数", async () => {
  await withRenderer(async (r) => {
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { CrowdingTab } = await r.load(`${QDIR}/CrowdingTab.tsx`);
    const { FlowTab } = await r.load(`${QDIR}/FlowTab.tsx`);
    const { StyleTab } = await r.load(`${QDIR}/StyleTab.tsx`);
    assert.match(textOf(r.html(() => createElement(AiPageProvider, null, createElement(CrowdingTab, { refreshNonce: 0 })), {})), /拥挤与趋同加载中…/);
    assert.match(textOf(r.html(() => createElement(AiPageProvider, null, createElement(FlowTab, { refreshNonce: 0 })), {})), /资金与杠杆动向加载中…/);
    assert.match(textOf(r.html(() => createElement(AiPageProvider, null, createElement(StyleTab, { refreshNonce: 0 })), {})), /风格检测加载中…/);
  });
});

/* ────────────────────────── 拥挤与趋同 ────────────────────────── */

test("拥挤与趋同:面板头声明「结构读数 + 条件命中率方向读数」;readings 行带值、分位、算式;风格超额带窗口说明", async () => {
  await withRenderer(async (r) => {
    const { CrowdingView, crowdingSummary, CROWD_CALIBER, NOT_SIGNAL } = await r.load(`${QDIR}/CrowdingTab.tsx`);
    const t = textOf(r.html(CrowdingView, { r: CROWDING }));

    // 面板头那句钉死的话:方向读数报出来,不藏(与后端 CROWDING_NOTE 同一口径)
    assert.ok(t.includes(NOT_SIGNAL), "面板头声明照常量钉死");
    assert.equal(NOT_SIGNAL, "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);拥挤是风险状态描述,不等于价格一定反转;历史频率读数,不是买卖建议");
    assert.match(t, /成交额集中度中位,风格池分位偏高/);
    assert.match(t, /数据日 2026-12-10 · 通达信盘后包,一个交易日收盘后一套/);

    // readings 表:值 + 分位 + 算式;分位上线是 0~1,表头「0~100」→ 显示 ×100 取整;
    // 样本不足的分位照写 sample_note 原文;没取到的画「—」不画 0
    assert.match(t, /前 10% 只数成交额占比 41\.20% 72 成交额前 10% 只数\(向上取整\)/);
    assert.match(t, /成交额 HHI 0\.0031小数 71/, "HHI 四位小数,不显示成 0.00");
    assert.match(t, /有效成交只数 2350只 样本不足\(N=12\):分位从上线日按快照累计/);
    assert.match(t, /成交额基尼系数 0\.61小数 55/);
    assert.match(t, /龙头领先度 — 样本不足\(N=0\):分位从上线日按快照累计/);

    // 口径弹窗的四个要点(常量对着查,弹窗点开才渲染)
    for (const part of ["通达信盘后包", "不混比", "上线日", "缺口"]) assert.ok(CROWD_CALIBER.includes(part), `口径缺:${part}`);
    assert.match(t, /口径/, "拥挤读数段头有「口径」按钮");

    // 风格区:池占比(上线 0~100 百分数)+ 分位(0~1 → ×100)+ 指数名;超额三窗;窗口说明照写;没算出来的行写原因
    assert.match(t, /风格拥挤与超额\(基准 sh000300\)/);
    assert.match(t, /风格池成交额占比 18\.70% · 分位 64 \(国证2000 · 样本 96 天\)/);
    assert.match(t, /国证2000 sz399303 20日 \+3\.20 个百分点 · 60日 -1\.40 个百分点 · 120日 — 120 日窗口:日期对齐后公共交易日不够/);
    assert.match(t, /中证1000 sh000852 没算出来:基准\(sh000300\)日 K 没取到,超额收益没算/);

    // 缺口与来源
    assert.match(t, /高换手占比:通达信盘后包没有换手率字段,逐股 baostock 全市场太慢,列为缺口不造数/);
    assert.match(t, /来源:通达信盘后包/);

    // AI 上下文:只放市场读数,标题带日期由 Tab 拼(这里查内容)
    const s = crowdingSummary(CROWDING);
    assert.match(s, /拥挤与趋同:数据日 2026-12-10。成交额集中度中位,风格池分位偏高/);
    assert.match(s, /- 前 10% 只数成交额占比:41\.20%\(分位 72\) · 算式:成交额前 10% 只数\(向上取整\)/);
    assert.match(s, /- 成交额 HHI:0\.0031小数\(分位 71\)/);
    assert.match(s, /- 有效成交只数:2350只\(样本不足\(N=12\):分位从上线日按快照累计\)/);
    assert.match(s, /- 成交额基尼系数:0\.61小数\(分位 55\)/);
    assert.match(s, /- 龙头领先度:—\(样本不足\(N=0\):分位从上线日按快照累计\)/);
    assert.match(s, /风格池\(国证2000\)成交额占比 18\.70%,分位 64 · 样本 96 天/);
    assert.match(s, /- 国证2000\(sz399303\)超额:20日 \+3\.20 个百分点 \/ 60日 -1\.40 个百分点 \/ 120日 —,120 日窗口:日期对齐后公共交易日不够/);
    assert.match(s, /- 中证1000\(sh000852\)超额没算出来:基准\(sh000300\)日 K 没取到,超额收益没算/);
    assert.match(s, /缺口:高换手占比:通达信盘后包没有换手率字段/);
    assert.doesNotMatch(s, /买入|卖出|目标价|推荐/, "上下文不带荐股措辞");
  });
});

test("拥挤与趋同:整页 / 池子没算出来写原因不写 0;空 readings 有空态", async () => {
  await withRenderer(async (r) => {
    const { CrowdingView } = await r.load(`${QDIR}/CrowdingTab.tsx`);

    const off: CrowdingResult = { ...CROWDING, available: false, reason: "DataNotAvailable: 通达信盘后包没取到" };
    const t = textOf(r.html(CrowdingView, { r: off }));
    assert.match(t, /这一项没算出来:通达信盘后包没取到/, "异常类名被 cleanReason 去掉");
    assert.doesNotMatch(t, /前 10% 只数成交额占比/, "整页没算出来时 readings 表不画");

    const poolOff: CrowdingResult = { ...CROWDING, style: { ...CROWDING.style, pool: { ...CROWDING.style.pool, available: false, reason: "池子成分名单没取到", share: null, share_percentile: null } } };
    const t2 = textOf(r.html(CrowdingView, { r: poolOff }));
    assert.match(t2, /风格池成交额占比没算出来:池子成分名单没取到\(不显示成 0\)/);
    assert.match(t2, /国证2000 sz399303/, "池子失败不连累超额各行");

    const empty: CrowdingResult = { ...CROWDING, readings: [] };
    assert.match(textOf(r.html(CrowdingView, { r: empty })), /没有可显示的读数/);
  });
});

/* ────────────────────────── 方向读数卡(条件命中率) ────────────────────────── */

test("方向读数卡:direction 带来 → 逐条件报命中率与样本数;没带来 → 卡如实不出现,结构读数照旧", async () => {
  await withRenderer(async (r) => {
    const { CrowdingView } = await r.load(`${QDIR}/CrowdingTab.tsx`);
    const { FlowView } = await r.load(`${QDIR}/FlowTab.tsx`);

    const t = textOf(r.html(CrowdingView, { r: CROWDING, direction: DIRECTION }));
    assert.match(t, /方向读数 · 条件命中率/);
    assert.match(t, /历史同结构日子的次日上涨频率\(2026-04-13 ~ 2026-10-09\)/, "窗口首末日写清楚,不冒充全历史");
    assert.match(t, /收盘在 20 日均线上方 最新一根满足 60% 次日上涨率 · n=40/);
    assert.match(t, /收盘创前 20 日新高 最新一根不满足 — 次日上涨率 · n=12\(不足 30 报空\)/, "样本不足报空,不拿小样本冒充概率");
    assert.match(t, /连续三根收涨 最新一根满足 52% 次日上涨率 · n=31/, "0.5161… ×100 取整 = 52%");
    assert.match(t, /收盘在当日区间上三分之一 最新一根不满足 — 次日上涨率 · n=0\(不足 30 报空\)/);
    assert.match(t, /算式见 calc\/SPEC\.md §2e/, "算式出处上屏");
    assert.match(t, /市场级条件命中率方向读数\(基准指数日 K\)/, "脚注点名市场级口径,不是逐只个股");

    // 资金页同一张卡、同一份口径(渲染统一走 DirectionReadCard)
    const tf = textOf(r.html(FlowView, { r: FLOWS, direction: DIRECTION }));
    assert.match(tf, /方向读数 · 条件命中率/);
    assert.match(tf, /收盘在 20 日均线上方 最新一根满足 60% 次日上涨率 · n=40/);
    assert.match(tf, /市场级条件命中率方向读数\(基准指数日 K\)/);

    // 没取到 direction(null / 缺省)→ 卡不出现,结构读数与缺口照旧(不显示成 0、不冒充)
    for (const dir of [null, undefined]) {
      const t2 = textOf(r.html(CrowdingView, { r: CROWDING, direction: dir }));
      assert.doesNotMatch(t2, /方向读数 · 条件命中率/);
      assert.match(t2, /成交额集中度中位/);
      const t3 = textOf(r.html(FlowView, { r: FLOWS, direction: dir }));
      assert.doesNotMatch(t3, /方向读数 · 条件命中率/);
      assert.match(t3, /两融余额小幅上升/);
    }

    // 方向卡脚注不带荐股措辞(整卡文字对着查)
    assert.doesNotMatch(t, /买入|卖出|目标价|推荐/, "方向读数不带荐股措辞");
  });
});

/* ────────────────────────── 资金与杠杆动向 ────────────────────────── */

test("资金与杠杆动向:三块各自标数据日;两融 T+1、龙虎榜、ETF 份额按变化幅度降序", async () => {
  await withRenderer(async (r) => {
    const { FlowView, flowsSummary, NOT_SIGNAL } = await r.load(`${QDIR}/FlowTab.tsx`);
    const t = textOf(r.html(FlowView, { r: FLOWS }));

    assert.ok(t.includes(NOT_SIGNAL), "面板头声明照常量钉死");
    assert.equal(NOT_SIGNAL, "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);描述已发生的资金与杠杆动向,不等于价格一定怎么走;历史频率读数,不是买卖建议");
    assert.match(t, /两融余额小幅上升,ETF 份额变化集中在宽基/);
    assert.match(t, /三榜数据日不同,逐块标注/);

    // ① 两融:数据日是上一交易日(T+1),金额换算成亿,占流通市值比分位、5 / 20 日累计都在
    assert.match(t, /两融/);
    assert.match(t, /数据日 2026-12-09 —— 两融披露是 T\+1,今天看到的是上一交易日的数/);
    assert.match(t, /18,200 亿 两融余额 17,900 亿 融资余额 310 亿 融券余额 240 亿 融资净买入/);
    assert.match(t, /融资余额占流通市值比 2\.31% · 分位 71 \(样本 96 天\)/);
    assert.match(t, /累计买入净额:近 5 日 860 亿 · 近 20 日 2,100 亿/);
    assert.match(t, /序列共 96 天;分位按这些天的每日快照累计/);

    // ② 龙虎榜:上榜家数、净买前列、当日涨跌幅(信封没给的画「—」)、上榜原因、机构注记
    assert.match(t, /龙虎榜日榜/);
    assert.match(t, /数据日 2026-12-10\(盘后公布\)/);
    assert.match(t, /上榜 48 家 · 净买前列\(最多 10 只\)/);
    assert.match(t, /甲股 600001 3\.2 亿 12\.40% 日涨幅偏离值/);
    assert.match(t, /乙股 000002 -1\.5 亿 — 三日涨幅偏离值/, "涨跌幅没给的画「—」不画 0");
    assert.match(t, /机构席位出现在买方 3 次/);

    // ③ ETF:按 |change_pct| 降序(6.67 → -6.25 → 5.88),覆盖率、排除带原因、深市快照
    assert.match(t, /ETF 份额变化\(沪市\)/);
    assert.match(t, /数据日 2026-12-10,对比前一个份额日 2026-12-09;份额单位万份/);
    assert.match(t, /按变化幅度降序 · 覆盖率 94%/);
    assert.ok(t.indexOf("沪深300ETF") < t.indexOf("证券ETF") && t.indexOf("证券ETF") < t.indexOf("科创50ETF"), "按变化幅度降序");
    assert.match(t, /沪深300ETF 510300 320,000 300,000 \+6\.67%/);
    assert.match(t, /证券ETF 512880 150,000 160,000 -6\.25%/);
    assert.match(t, /科创50ETF 588000 900,000 850,000 \+5\.88%/);
    assert.match(t, /排除 1 只\(带原因\)/);
    assert.match(t, /沪深300ETF增强\(510310\):份额数据缺失/);
    assert.match(t, /深市快照:210 只 · 深市快照为交易所份额公告口径/);

    // 缺口与来源
    assert.match(t, /深市 ETF 份额快照 2026-12-10 没取到/);
    assert.match(t, /来源:交易所盘后披露/);

    const s = flowsSummary(FLOWS);
    assert.match(s, /资金与杠杆动向:页面数据日 2026-12-10。两融余额小幅上升,ETF 份额变化集中在宽基/);
    assert.match(s, /两融\(数据日 2026-12-09,T\+1\):余额 18,200 亿,融资 17,900 亿,融券 310 亿,净买入 240 亿/);
    assert.match(s, /融资余额占流通市值比 2\.31%\(分位 71,样本 96 天\);累计买入净额:5 日 860 亿,20 日 2,100 亿/);
    assert.match(s, /龙虎榜\(数据日 2026-12-10\):上榜 48 家;净买前列:甲股\(600001\)净买 3\.2 亿,涨跌幅 12\.40%,日涨幅偏离值;乙股\(000002\)净买 -1\.5 亿,三日涨幅偏离值/);
    assert.match(s, /机构席位出现在买方 3 次/);
    assert.match(s, /ETF 份额变化\(数据日 2026-12-10,对比 2026-12-09\):覆盖率 94%/);
    assert.match(s, /沪深300ETF\(510300\)320,000→对比 300,000 万份 \+6\.67%/);
    assert.match(s, /排除 沪深300ETF增强\(份额数据缺失\);深市:210 只,深市快照为交易所份额公告口径/);
    assert.match(s, /时效:两融 T\+1,龙虎榜与 ETF 份额为盘后当日/);
    assert.match(s, /缺口:深市 ETF 份额快照 2026-12-10 没取到/);
    assert.doesNotMatch(s, /买入建议|卖出|目标价|推荐/, "上下文不带荐股措辞");
  });
});

test("资金与杠杆动向:每块没算出来写原因;整页失败时三块不摆", async () => {
  await withRenderer(async (r) => {
    const { FlowView, flowsSummary } = await r.load(`${QDIR}/FlowTab.tsx`);

    const off: FlowsResult = {
      ...FLOWS,
      margin: { ...FLOWS.margin, available: false, reason: "两融接口没取到" },
      lhb: { ...FLOWS.lhb, available: false, reason: "龙虎榜还没公布" },
      etf: { ...FLOWS.etf, available: false, reason: "份额数据缺失" },
    };
    const t = textOf(r.html(FlowView, { r: off }));
    assert.match(t, /这一项没算出来:两融接口没取到/);
    assert.match(t, /这一项没算出来:龙虎榜还没公布/);
    assert.match(t, /这一项没算出来:份额数据缺失/);
    assert.doesNotMatch(t, /18,200 亿/, "没算出来的块不摆数");

    const dead: FlowsResult = { ...FLOWS, available: false, reason: "DataNotAvailable: 交易所盘后披露没取到" };
    const t2 = textOf(r.html(FlowView, { r: dead }));
    assert.match(t2, /这一项没算出来:交易所盘后披露没取到/);
    assert.match(t2, /深市 ETF 份额快照 2026-12-10 没取到/, "整页失败时缺口照列");

    const s = flowsSummary({ ...FLOWS, margin: off.margin, lhb: off.lhb, etf: off.etf });
    assert.match(s, /两融:没算出来\(两融接口没取到\)/);
    assert.match(s, /龙虎榜:没算出来\(龙虎榜还没公布\)/);
    assert.match(s, /ETF 份额:没算出来\(份额数据缺失\)/);
    assert.match(flowsSummary(dead), /整页没算出来:交易所盘后披露没取到/);
  });
});

/* ────────────────────────── 风格检测 ────────────────────────── */

test("风格检测:面板头声明「历史价格事实,不是信号」;每风格逐窗口报收益与超额;窗口不够与单风格失败各写原因", async () => {
  await withRenderer(async (r) => {
    const { StyleView, styleSummary, STYLE_NOT_SIGNAL, STYLE_CALIBER } = await r.load(`${QDIR}/StyleTab.tsx`);
    const t = textOf(r.html(StyleView, { r: STYLE }));

    // 面板头那句钉死的话:点名不是信号、不荐股
    assert.ok(t.includes(STYLE_NOT_SIGNAL), "面板头声明照常量钉死");
    assert.ok(STYLE_NOT_SIGNAL.includes("不是信号"), "钉死的话点名不是信号");
    assert.ok(STYLE_NOT_SIGNAL.includes("不写成买卖建议或择时"), "钉死的话点名不荐股");
    assert.match(t, /小盘风格超额为正,中证1000 领先/);
    assert.match(t, /数据日 2026-12-10 · 腾讯指数日 K,一个交易日收盘后一套/);
    assert.doesNotMatch(t, /盘中口径/, "settled 的不写盘中口径");

    // 窗口行:收益带 %、超额带「个百分点」;没算出来画「—」不画 0;窗口说明照写
    assert.match(t, /风格窗口收益与超额\(基准 沪深300 sh000300\)/);
    assert.match(t, /中证500 sh000905 20日 \+6\.42% · 超额 \+3\.18 个百分点 · 60日 -2\.50% · 超额 -1\.40 个百分点 · 120日 — · 超额 —/);
    assert.match(t, /120 日窗口:日期对齐后公共交易日只有 96 个\(窗口 120 需要 121 个\)/, "窗口不够照实写原因");
    assert.match(t, /中证1000 sh000852 20日 \+9\.25% · 超额 \+6\.01 个百分点/);
    assert.match(t, /国证2000 sz399303 没算出来:腾讯日 K 没取到/, "单风格失败只写那一行,不拖垮整页");

    // 公共交易日与口径
    assert.match(t, /基准与风格日期对齐后公共交易日 96 天/);
    for (const part of ["公共交易日", "百分点", "不硬算", "缺口", "指数代理"]) assert.ok(STYLE_CALIBER.includes(part), `口径缺:${part}`);
    assert.match(t, /口径/, "风格段头有「口径」按钮");

    // 缺口与来源
    assert.match(t, /指数日 K 只有价格维度/);
    assert.match(t, /来源:腾讯指数日 K \+ calc\.style/);

    // AI 上下文:只放市场读数,不带任何买卖措辞
    const s = styleSummary(STYLE);
    assert.match(s, /风格检测:数据日 2026-12-10。小盘风格超额为正,中证1000 领先/);
    assert.match(s, /风格窗口收益与超额\(基准 沪深300,窗口 20 \/ 60 \/ 120 交易日\):/);
    assert.match(s, /- 中证500\(sh000905\):20日 \+6\.42% \/ 超额 \+3\.18 个百分点 \/ 60日 -2\.50% \/ 超额 -1\.40 个百分点 \/ 120日 — \/ 超额 —/);
    assert.match(s, /- 国证2000\(sz399303\)没算出来:腾讯日 K 没取到/);
    assert.match(s, /时效:腾讯指数日 K,一个交易日收盘后一套/);
    assert.match(s, /缺口:指数日 K 只有价格维度/);
    assert.doesNotMatch(s, /买入|卖出|目标价|推荐/, "上下文不带荐股措辞");
  });
});

test("风格检测:整页没算出来写原因;空 rows 有空态;settled=false 写明盘中口径", async () => {
  await withRenderer(async (r) => {
    const { StyleView } = await r.load(`${QDIR}/StyleTab.tsx`);

    const off: StyleResult = { ...STYLE, available: false, reason: "DataNotAvailable: 基准(沪深300)日 K 没取到" };
    const t = textOf(r.html(StyleView, { r: off }));
    assert.match(t, /这一项没算出来:基准\(沪深300\)日 K 没取到/, "异常类名被 cleanReason 去掉");
    assert.doesNotMatch(t, /中证500/, "整页没算出来时不摆行");
    assert.match(t, /指数日 K 只有价格维度/, "整页失败时缺口照列");

    const empty: StyleResult = { ...STYLE, rows: [] };
    assert.match(textOf(r.html(StyleView, { r: empty })), /没有可比对的风格/);

    const intraday = textOf(r.html(StyleView, { r: { ...STYLE, settled: false } }));
    assert.match(intraday, /盘中口径,末根数字还会变/);
  });
});

/* ────────────────────────── 请求契约 ────────────────────────── */

test("请求契约:quant_crowding / quant_flows / quant_style 是当下口径 —— 不发 date;刷新带 refresh=1", async () => {
  const urls: string[] = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.shortlineView("quant_crowding", {});
    await backend.shortlineView("quant_flows", { refresh: true });
    await backend.shortlineView("quant_style", {});
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(urls.length, 3);
  assert.match(urls[0]!, /^\/api\/view\/quant_crowding\?/, "当下口径不发 date,后端自己定最近定稿交易日");
  assert.doesNotMatch(urls[0]!, /date=/);
  assert.match(urls[1]!, /^\/api\/view\/quant_flows\?refresh=1$/);
  assert.match(urls[2]!, /^\/api\/view\/quant_style\?/, "风格检测同为当下口径,不发 date");
  assert.doesNotMatch(urls[2]!, /date=/);
});

test("请求契约:方向读数走 tpo_profile,只带 symbol(基准指数日 K);段头刷新才带 refresh=1", async () => {
  assert.equal(DIRECTION_BENCHMARK, "sh000300", "基准指数 = 沪深300,与量化研究风格超额基准同款写法");
  const urls: string[] = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ direction: null }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.tpoProfile<{ direction: unknown }>({ symbol: DIRECTION_BENCHMARK });
    await backend.tpoProfile<{ direction: unknown }>({ symbol: DIRECTION_BENCHMARK, refresh: true });
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(urls.length, 2);
  assert.match(urls[0]!, /^\/api\/view\/tpo_profile\?symbol=sh000300$/, "日 K 口径不发 period / day");
  assert.match(urls[1]!, /^\/api\/view\/tpo_profile\?symbol=sh000300&refresh=1$/);
});

// 四度空间(TPO / Market Profile)的 web 层:页面壳(大盘 / 个股两个范围、分钟 / 日 / 周 / 月档位)、网格图、
// 分布读数、方向读数卡(条件命中率)、AI 上下文、请求契约。
// 夹具按 tpo/viewTypes.ts 的钉死契约造,数字与 orchestrator 兄弟测试同构(calc fixture A —— 桶宽 0.05、POC 10.225、
// VA 10.00~10.40、IB 9.80~10.60、44 字母);另造一份带缺口行的小夹具与一份日档跨期剖面夹具(IB = 首根 K 线高低)。
// 方向读数夹具与 orchestrator test/tpo.test.ts / quant.test.ts 同构(四个条件两个满足、一个样本不足报空)。
// note / 时效 / 来源 / 固定缺口与 orchestrator finance/tpo/profile.ts 同一套字符串(视图只读不拼),
// 日 / 周 / 月档另有跨期口径的一套(*_MULTI)。
// SSR 首屏跑不了 effect:取数中的样子断言「四度空间加载中…」,取到以后的样子把数据当 props 传给 TpoView,
// 请求构造钉在 backend.tpoProfile,代码归一钉在 cnTpoSymbol(照 quant.test.ts 的做法)。
// 个股范围还多一段公告(综合信息):列表五种样子把 notes 当 props 传给 StockNotesView,
// 上下文拼接钉在 tpoAiContext / stockNotesSummary(纯函数),大盘那套建议与上下文原样不动。
// 🔴 只断言用户看得到的内容,不断言源码文字。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import type { Announcement } from "../src/verticals/finance/lib/api.ts";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { cnTpoSymbol } from "../src/verticals/finance/tpo/marketCode.ts";
import type { TpoResult } from "../src/verticals/finance/tpo/viewTypes.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const TDIR = "/src/verticals/finance/tpo";
const PAGE = "/src/verticals/finance/pages/Tpo.tsx";
const ANCHOR = "2026-10-09";

/* ────────────────────────── 夹具(与 orchestrator test/tpo.test.ts 同构) ────────────────────────── */

const NOTE = "时间价格分布,不是信号 —— POC / 价值区域 / IB / HVN / LVN 都是字母落点的事后分布,不预示后续走势、不构成买卖建议;分布算式见 calc/SPEC.md §2d;方向读数是条件命中率(条件 + 最新一根是否满足 + 历史同结构日子的次日上涨率 + 样本数,算式与样本数见 calc/SPEC.md §2e),是历史频率读数、不是预测";
const TIMELINESS = "腾讯分钟线只给最近 320 根,窗口天数随档位变(m5 ≈ 6.7 个交易日、m1 ≈ 1.3 天、m15 ≈ 20 天、m30 ≈ 40 天、m60 ≈ 80 天),窗口外的日子如实报缺口;盘中也出结果,当日最后一根 ≥ 15:00 才算收完(settled);页面默认读缓存(5 分钟时效),refresh=1 现取。";
const TIMELINESS_MULTI = "腾讯日 / 周 / 月 K 线最多回看 640 根(日 ≈ 2.6 年、周 ≈ 12 年、月 ≈ 53 年),窗口外的周期如实报缺口;日 / 周 / 月档默认前复权(qfq);末根所在周期没走完 = 未收完(settled=false,数字还会变);方向读数固定按日 K 算(最近 160 根),与档位无关;页面默认读缓存(5 分钟时效),refresh=1 现取。";
const SOURCE = "腾讯分钟 K 线(tx_kline 同源,最近 320 根)→ calc.tpo.tpo_profile(自动桶宽 / 70% 价值区域 / IB 30 分钟);分钟只有不复权;指数报点、个股报元";
const SOURCE_MULTI = "腾讯日 / 周 / 月 K 线(默认前复权 qfq,最多 640 根)+ 日 K 条件命中率 → calc.tpo.tpo_profile / conditional_up_rate;指数报点、个股报元";
const GAPS = [
  "腾讯分钟线只给最近 320 根:窗口天数随档位变(m5 ≈ 6.7 个交易日、m1 ≈ 1.3 天、m15 ≈ 20 天、m30 ≈ 40 天、m60 ≈ 80 天),更早的日子取不到,如实报缺口不造数",
  "北交所不支持(腾讯分钟线为空)",
  "分钟 K 线只有不复权价:除权除息日分布在价格上有跳空",
  "IB / HVN / LVN / 价值区域阈值固定(IB 30 分钟、70% 字母、1.5× / 0.5× 密度倍率):改口径 = 改 calc 版本,不在视图层调",
];
const GAPS_MULTI = [
  "腾讯日 / 周 / 月 K 线最多回看 640 根(日 ≈ 2.6 年、周 ≈ 12 年、月 ≈ 53 年),更早的周期取不到,如实报缺口不造数",
  "北交所不支持(腾讯日 / 周 / 月 K 线同样为空)",
  "日 / 周 / 月档默认前复权(qfq):除权除息日分布在价格上连续,但高分红股的早年价格可能被等差复权减成负数(腾讯 K 线接口自己会拒 ≤0)",
  "IB / HVN / LVN / 价值区域阈值固定(70% 字母、1.5× / 0.5× 密度倍率);日 / 周 / 月档 IB = 首根 K 线高低:改口径 = 改 calc 版本,不在视图层调",
];
/** 方向读数没取到的原因(与 orchestrator test/tpo.test.ts 的 dirfail 夹具同一句) */
const DIR_ERR = "日 K 线没取到(RuntimeError): 腾讯 K 线三个入口均不可用";

/** 方向读数夹具:四个条件两个满足、一个样本不足报空 —— 与 quant.test.ts / orchestrator tpo.test.ts 同构 */
const DIRECTION = {
  status: "ok",
  conditions: [
    { key: "above_ma20", label: "收盘在 20 日均线上方", state: true, samples: 40, up_count: 24, up_rate: 0.6 },
    { key: "breakout_20", label: "收盘创前 20 日新高", state: false, samples: 12, up_count: null, up_rate: null },
    { key: "three_up", label: "连续三根收涨", state: true, samples: 31, up_count: 16, up_rate: 0.5161290322580645 },
    { key: "upper_third", label: "收盘在当日区间上三分之一", state: false, samples: 0, up_count: null, up_rate: null },
  ],
  lookback: 120, min_samples: 30, bars: 160, first_date: "2026-04-13", last_date: ANCHOR,
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const COUNTS = [1, 1, 1, 2, 3, 4, 5, 4, 5, 4, 4, 3, 2, 2, 1, 1, 1]; // 合计 44
const COL_TIMES = ["09:35", "09:40", "09:45", "09:50", "09:55", "10:00"]; // calc fixture A 的 6 根 m5
const lettersOf = (c: number) => Array.from({ length: c }, (_, k) => String.fromCharCode(65 + k));
const rowsOf = (base: number, bucket: number, counts: number[]) => counts.map((c, i) => ({
  idx: i, low: r3(base + i * bucket), high: r3(base + (i + 1) * bucket), mid: r3(base + (i + 0.5) * bucket), count: c, letters: lettersOf(c),
}));
const columnsOf = (times: string[]) => times.map((time, i) => ({ index: i, letter: String.fromCharCode(65 + i), time }));

/** fixture A:指数、m5、已收完;summary 照 orchestrator summarizeTpo 的产出逐字写 */
const TPO: TpoResult = {
  symbol: "sh000001", day: ANCHOR, period: "m5", unit: "点",
  available: true, reason: null, settled: true, bars: 6,
  window: { first: "2026-09-30", last: ANCHOR, bars: 288 },
  profile: {
    status: "ok", value: 10.225, unit: "点", reason: null,
    details: {
      bars: 6,
      day: { low: 9.8, high: 10.6, mid: 10.2, first_time: "09:35", last_time: "10:00" },
      bucket: 0.05, bucket_mode: "auto", base: 9.8,
      rows: rowsOf(9.8, 0.05, COUNTS),
      columns: columnsOf(COL_TIMES),
      row_counts: COUNTS, total_letters: 44,
      poc: { idx: 8, low: 10.2, high: 10.25, mid: 10.225, count: 5, letters: lettersOf(5) },
      value_area: { lo_idx: 4, hi_idx: 11, val: 10.0, vah: 10.4, letters: 32, coverage: 32 / 44, target: 31 },
      ib: { minutes: 30, first_time: "09:30", bars: 6, high: 10.6, low: 9.8, basis: "minutes" },
      hvn_rows: [5, 6, 7, 8, 9, 10], lvn_rows: [0, 1, 2, 14, 15, 16],
      gaps: [],
      params: { period: "m5", day: ANCHOR, bucket: "auto", max_rows: 26, va_pct: 0.7, ib_minutes: 30, hvn_factor: 1.5, lvn_factor: 0.5 },
    },
  },
  direction: DIRECTION, direction_error: null,
  gaps: [...GAPS],
  summary: "2026-10-09 sh000001 · m5 分钟 · 6 根(当日已收完):POC 10.225点(字母 5 个);价值区域 10 ~ 10.4点(覆盖 72.7% 字母);IB 9.8 ~ 10.6点;网格 17 行 × 6 列,缺口 0 段。",
  note: NOTE, timeliness: TIMELINESS, source: SOURCE, generated_at: "2026-10-10T08:00:00.000Z",
};

/** fixture B:个股、小网格、行 2 是 0 字母的缺口行(10 字母、POC 行 3、VA 3~5、HVN 行 3) */
const B_COUNTS = [1, 2, 0, 4, 2, 1];
const GAPPED: TpoResult = {
  symbol: "sz300308", day: ANCHOR, period: "m5", unit: "元",
  available: true, reason: null, settled: true, bars: 6,
  window: { first: "2026-09-30", last: ANCHOR, bars: 288 },
  profile: {
    status: "ok", value: 10.35, unit: "元", reason: null,
    details: {
      bars: 6,
      day: { low: 10.0, high: 10.6, mid: 10.3, first_time: "09:35", last_time: "10:00" },
      bucket: 0.1, bucket_mode: "auto", base: 10.0,
      rows: rowsOf(10.0, 0.1, B_COUNTS),
      columns: columnsOf(COL_TIMES),
      row_counts: B_COUNTS, total_letters: 10,
      poc: { idx: 3, low: 10.3, high: 10.4, mid: 10.35, count: 4, letters: lettersOf(4) },
      value_area: { lo_idx: 3, hi_idx: 5, val: 10.3, vah: 10.6, letters: 7, coverage: 0.7, target: 7 },
      ib: { minutes: 30, first_time: "09:30", bars: 6, high: 10.6, low: 10.0, basis: "minutes" },
      hvn_rows: [3], lvn_rows: [],
      gaps: [{ from_idx: 2, to_idx: 2 }],
      params: { period: "m5", day: ANCHOR, bucket: "auto", max_rows: 26, va_pct: 0.7, ib_minutes: 30, hvn_factor: 1.5, lvn_factor: 0.5 },
    },
  },
  direction: DIRECTION, direction_error: null,
  gaps: [...GAPS],
  summary: "2026-10-09 sz300308 · m5 分钟 · 6 根(当日已收完):POC 10.35元(字母 4 个);价值区域 10.3 ~ 10.6元(覆盖 70% 字母);IB 10 ~ 10.6元;网格 6 行 × 6 列,缺口 1 段。",
  note: NOTE, timeliness: TIMELINESS, source: SOURCE, generated_at: "2026-10-10T08:00:00.000Z",
};

/** 取不到:窗口外的日子 —— 原因写明,不拿空网格冒充;方向读数也随 reshape 置空 */
const OFF: TpoResult = {
  ...TPO,
  day: "2026-09-01", available: false, reason: "DataNotAvailable: 分布没取到(2026-09-01 不在腾讯分钟线窗口里)",
  settled: false, bars: null, window: null, profile: null,
  direction: null, direction_error: null,
  summary: "2026-09-01:分布没取到(原因见 reason 与缺口清单)。",
};

/** fixture C:日档跨期合成剖面(5 根日 K、桶宽 0.2、9 字母、POC 行 2、VA 行 1–3、IB = 首根 K 线高低) */
const M_DATES = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
const M_COUNTS = [1, 2, 3, 2, 1]; // 合计 9
const MULTI: TpoResult = {
  symbol: "sh000001", day: "2026-12-04", period: "day", unit: "点",
  available: true, reason: null, settled: true, bars: 5,
  window: { first: "2026-11-30", last: "2026-12-04", bars: 5 },
  profile: {
    status: "ok", value: 10.5, unit: "点", reason: null,
    details: {
      bars: 5,
      day: { low: 10.0, high: 10.9, mid: 10.45, first_time: "2026-11-30", last_time: "2026-12-04" },
      bucket: 0.2, bucket_mode: "auto", base: 10.0,
      rows: rowsOf(10.0, 0.2, M_COUNTS),
      columns: columnsOf(M_DATES),
      row_counts: M_COUNTS, total_letters: 9,
      poc: { idx: 2, low: 10.4, high: 10.6, mid: 10.5, count: 3, letters: lettersOf(3) },
      value_area: { lo_idx: 1, hi_idx: 3, val: 10.2, vah: 10.8, letters: 7, coverage: 7 / 9, target: 7 },
      ib: { minutes: 30, first_time: "2026-11-30", bars: 1, high: 10.5, low: 10.0, basis: "first_bar" },
      hvn_rows: [2], lvn_rows: [],
      gaps: [],
      params: { period: "day", day: "2026-12-04", bucket: "auto", max_rows: 26, va_pct: 0.7, ib_minutes: 30, hvn_factor: 1.5, lvn_factor: 0.5 },
    },
  },
  direction: DIRECTION, direction_error: null,
  gaps: [...GAPS_MULTI],
  summary: "2026-12-04 sh000001 · 日 K · 5 根(末根已收完):POC 10.5点(字母 3 个);价值区域 10.2 ~ 10.8点(覆盖 77.8% 字母);IB(首根 K 线高低) 10 ~ 10.5点;网格 5 行 × 5 列,缺口 0 段。",
  note: NOTE, timeliness: TIMELINESS_MULTI, source: SOURCE_MULTI, generated_at: "2026-10-10T08:00:00.000Z",
};

/* ────────────────────────── 页面壳 ────────────────────────── */

test("页面壳:大盘 / 个股两个范围,指数、档位(分钟 + 日 / 周 / 月)、日子都在页面上;缺省大盘、缺省 5 分、缺省最新一天", async () => {
  await withRenderer(async (r) => {
    const { Tpo } = await r.load(PAGE);
    const { MemoryRouter, Routes, Route } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const render = (entry: string) => {
      const html = r.html(() => createElement(MemoryRouter, { initialEntries: [entry] },
        createElement(AiPageProvider, null,
          createElement(Routes, null,
            createElement(Route, { path: "/tpo", element: createElement(Tpo) })))), {});
      return { t: textOf(html), html };
    };
    const pressed = (html: string) => (html.match(/aria-pressed="true"/g) ?? []).length;

    const def = render("/tpo");
    assert.match(def.t, /四度空间/);
    assert.match(def.t, /分布是事后事实,不是信号/, "页头副标题带着口径声明");
    assert.match(def.t, /方向读数是条件命中率\(算式与样本数见 calc\/SPEC\.md §2e\),是历史频率读数、不构成买卖建议/, "方向读数的口径跟着副标题上屏");
    assert.match(def.t, /刷新/);
    assert.match(def.html, /aria-label="四度空间范围"/);
    assert.match(def.t, /大盘 个股/);
    // 大盘缺省:指数选择摆出来、缺省选中上证;个股范围不摆指数
    assert.match(def.html, /aria-label="指数选择"/);
    assert.match(def.t, /上证指数 沪深300 深证成指 创业板指/);
    assert.match(def.html, /aria-pressed="true"[^>]*>上证指数</);
    // 档位与日子:五个分钟档 + 日 / 周 / 月、缺省 5 分;日子留空 = 最新有分钟数据的一天
    assert.match(def.html, /aria-label="档位"/);
    assert.match(def.t, /1 分 5 分 15 分 30 分 60 分 日 周 月/);
    assert.match(def.html, /aria-pressed="true"[^>]*>5 分</);
    assert.match(def.t, /日子/);
    assert.match(def.t, /留空 = 最新有分钟数据的一天;腾讯分钟线只回看最近 320 根/);
    // 面板挂上,取数中(SSR 跑不了 effect)
    assert.match(def.t, /四度空间加载中…/);
    assert.match(def.t, /腾讯分钟线首取要十几秒;窗口外的日子会如实报缺口/);
    assert.doesNotMatch(def.t, /公告加载中…|同一条链路/, "大盘范围不摆个股公告段");
    assert.equal(pressed(def.html), 3, "大盘分页 + 上证指数 + 5 分档");

    // 个股范围没给代码:摆代码输入与提示,不挂面板
    const st = render("/tpo?scope=stock");
    assert.match(st.t, /写一只沪深 6 位代码\(如 600519 \/ sz300308\),或从上面自选里点一只。北交所不支持\(腾讯 K 线为空\)/);
    assert.doesNotMatch(st.t, /上证指数/, "个股范围不摆指数选择");
    assert.doesNotMatch(st.t, /四度空间加载中…/, "没给代码不挂面板");
    assert.doesNotMatch(st.t, /公告加载中…|同一条链路/, "没给代码不摆公告段");
    assert.equal(pressed(st.html), 2, "个股分页 + 5 分档");

    // 个股给了代码:面板挂上;代码进输入框草稿;公告段也挂上(SSR 跑不了 effect,照实说「公告加载中…」)
    const one = render("/tpo?scope=stock&symbol=600519");
    assert.match(one.t, /四度空间加载中…/);
    assert.match(one.html, /value="600519"/);
    assert.match(one.t, /近期公告/);
    assert.match(one.t, /公告加载中…/, "公告取数中照实说,不摆 0 条");
    assert.match(one.t, /与「资讯雷达 → A股公告」同一条链路/, "写明公告用的是哪条已有链路");
    assert.match(one.t, /个股范围再结合近期公告一起读/, "页头副标题告诉读的人个股范围还结合公告");

    // 认不出的代码(北交所):如实说认不出,不猜
    const bad = render("/tpo?scope=stock&symbol=bj920001");
    assert.match(bad.t, /认不出「bj920001」是沪深代码/);
    assert.match(bad.t, /北交所不支持\(腾讯 K 线为空\)/);
    assert.doesNotMatch(bad.t, /四度空间加载中…/);
    assert.doesNotMatch(bad.t, /公告加载中…|同一条链路/, "认不出的代码不取公告");

    // 查询参数:指数、档位、日子都从地址读;不认识的回落到缺省
    const gem = render("/tpo?index=sz399006");
    assert.match(gem.html, /aria-pressed="true"[^>]*>创业板指</);
    const bogus = render("/tpo?index=nope");
    assert.match(bogus.html, /aria-pressed="true"[^>]*>上证指数</, "不认识的指数回落上证");
    const m15 = render("/tpo?period=m15");
    assert.match(m15.html, /aria-pressed="true"[^>]*>15 分</);
    assert.doesNotMatch(m15.html, /aria-pressed="true"[^>]*>5 分</, "15 分选中时 5 分不再标选中");
    // 日档:选中「日」,日子提示换成跨期口径(640 根 / 前复权 / 周期覆盖范围)
    const dk = render("/tpo?period=day");
    assert.match(dk.html, /aria-pressed="true"[^>]*>日</);
    assert.doesNotMatch(dk.html, /aria-pressed="true"[^>]*>5 分</, "日档选中时 5 分不再标选中");
    assert.match(dk.t, /留空 = 最新一根;日 \/ 周 \/ 月 K 线最多回看 640 根\(默认前复权\);周 \/ 月档的日子按周期覆盖范围认/);
    assert.equal(pressed(dk.html), 3, "日档也只标一个档位");
    const day = render("/tpo?day=2026-10-09");
    assert.match(day.html, /value="2026-10-09"/, "日子写进日期框");
  });
});

test("面板首屏:取数中照实说「加载中…」,不摆假数", async () => {
  await withRenderer(async (r) => {
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { TpoPanel } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const t = textOf(r.html(() => createElement(AiPageProvider, null, createElement(TpoPanel, { symbol: "sh000001", refreshNonce: 0 })), {}));
    assert.match(t, /四度空间加载中…/);
    assert.match(t, /腾讯分钟线首取要十几秒;窗口外的日子会如实报缺口/);
  });
});

/* ────────────────────────── 分布视图 ────────────────────────── */

test("分布视图:网格图(字母 / POC / VAH / VAL / 图例)+ 分布读数逐件报数;方向读数卡逐条件报命中率与样本数", async () => {
  await withRenderer(async (r) => {
    const { TpoView } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const html = r.html(TpoView, { r: TPO });
    const t = textOf(html);

    // 头部:口径声明 + 一句话读数 + 数据日行
    assert.ok(t.includes(NOTE));
    assert.ok(t.includes(TPO.summary));
    assert.match(t, /数据日 2026-10-09 · m5 分钟 · 6 根 · 当日已收完 · 腾讯分钟线只给最近 320 根/);

    // 方向读数卡(DirectionReadCard):条件 + 最新一根是否满足 + 次日上涨率 + 样本数;样本不足报空
    assert.match(t, /方向读数 · 条件命中率/);
    assert.match(t, /历史同结构日子的次日上涨频率\(2026-04-13 ~ 2026-10-09\)/, "窗口首末日写清楚,不冒充全历史");
    assert.match(t, /收盘在 20 日均线上方 最新一根满足 60% 次日上涨率 · n=40/);
    assert.match(t, /收盘创前 20 日新高 最新一根不满足 — 次日上涨率 · n=12\(不足 30 报空\)/, "样本不足报空,不拿小样本冒充概率");
    assert.match(t, /连续三根收涨 最新一根满足 52% 次日上涨率 · n=31/, "0.5161… ×100 取整 = 52%");
    assert.match(t, /收盘在当日区间上三分之一 最新一根不满足 — 次日上涨率 · n=0\(不足 30 报空\)/);
    assert.match(t, /条件命中率 = 窗口内同结构日中次日收涨\(收盘 > 前收\)的比例,算式见 calc\/SPEC\.md §2e/, "算式出处上屏");
    assert.match(t, /历史频率读数,不是预测模型,也不构成买卖建议/);
    assert.match(t, /方向读数固定按日 K 计算,与上方分布档位无关/, "卡脚注点名方向读数与档位无关");

    // 网格图:SVG 行 × 列;POC / VAH / VAL 标记;行标签与时间标签;图例六件
    assert.match(html, /aria-label="TPO 网格:17 行价格桶 × 6 列时间桶"/);
    for (const part of ["10.225", "POC", "VAH", "VAL", "09:35", "10:00"]) assert.ok(t.includes(part), `网格缺:${part}`);
    assert.ok(t.includes("POC 行(字母最多)"));
    assert.ok(t.includes("价值区域(70% 字母)"));
    assert.ok(t.includes("HVN 行字母加粗"));
    assert.ok(t.includes("LVN 行字母淡化"));
    assert.ok(t.includes("空行 = 缺口(0 字母)"));
    assert.ok(t.includes("行 = 价格桶(桶宽 0.05·自动),列 = 时间桶(每根 K 线一列)"));

    // 段头与口径
    assert.ok(t.includes("TPO 网格"));
    assert.ok(t.includes("行 = 价格桶、列 = 时间桶"));
    assert.ok(t.includes("分布读数"));
    assert.ok(t.includes("全部由 calc.tpo.tpo_profile 算出"));
    assert.ok(t.includes("口径"));

    // 分布读数:值 + 口径写行尾;没值画「—」的分支在 OFF 夹具里查
    assert.ok(t.includes("POC(字母最多的价格桶) 10.225 点(5 字母) 桶 10.2 ~ 10.25;并列取离当日中点最近"));
    assert.ok(t.includes("价值区域(VAL ~ VAH) 10 ~ 10.4 点(32 字母) 覆盖 72.7% 字母(目标 31 个,70% 向上取整);行 4–11"));
    assert.ok(t.includes("IB(开盘区间) 9.8 ~ 10.6 点(6 根) 自首根 09:30 起 30 分钟"));
    assert.ok(t.includes("当日高低 10.6 / 9.8 点 中点 10.2;覆盖时段 09:35 ~ 10:00"));
    assert.ok(t.includes("价格桶宽 0.05 点(自动) 网格原点 9.8;0.05 × 17 行"));
    assert.ok(t.includes("网格 17 行 × 6 列 字母共 44 个;当日 6 根 K 线"));
    assert.ok(t.includes("HVN / LVN 6 行 / 6 行 HVN = 字母数 ≥ 均值×1.5;LVN = 0 < 字母数 ≤ 均值×0.5"));
    assert.ok(t.includes("缺口 0 段 · 0 行 没有 0 字母的价格桶段"));
    assert.ok(t.includes("收完没有 当日已收完 当日最后一根 ≥ 15:00,或数据日在今天之前,才算收完"));

    // 缺口与来源
    for (const g of GAPS) assert.ok(t.includes(g), `缺口缺:${g}`);
    assert.ok(t.includes(`来源:${SOURCE}`));
  });
});

test("分布视图(日 / 周 / 月档):跨期合成剖面 —— IB = 首根 K 线高低、窗口高低、末根收完口径、缺口清单跟跨期那套", async () => {
  await withRenderer(async (r) => {
    const { TpoView } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const html = r.html(TpoView, { r: MULTI });
    const t = textOf(html);
    assert.match(html, /aria-label="TPO 网格:5 行价格桶 × 5 列时间桶"/);
    assert.ok(t.includes(MULTI.summary));
    assert.match(t, /数据日 2026-12-04 · 日 K · 5 根 · 末根已收完/);
    assert.ok(t.includes(TIMELINESS_MULTI));
    assert.ok(t.includes("行 = 价格桶(桶宽 0.2·自动),列 = 时间桶(每根 K 线一列)"));
    assert.ok(t.includes("POC(字母最多的价格桶) 10.5 点(3 字母) 桶 10.4 ~ 10.6;并列取离当日中点最近"));
    assert.ok(t.includes("价值区域(VAL ~ VAH) 10.2 ~ 10.8 点(7 字母) 覆盖 77.8% 字母(目标 7 个,70% 向上取整);行 1–3"));
    assert.ok(t.includes("IB(开盘区间) 10 ~ 10.5 点(1 根) IB = 首根 K 线高低(日 / 周 / 月档:30 分钟窗口不足一根 K 线)"));
    assert.ok(t.includes("窗口高低 10.9 / 10 点 中点 10.45;覆盖周期 2026-11-30 ~ 2026-12-04"));
    assert.ok(t.includes("网格 5 行 × 5 列 字母共 9 个;窗口内 5 根 K 线"));
    assert.ok(t.includes("收完没有 末根已收完 末根(最新一期)的周期走完才算收完:日档当天没收盘、周 / 月档本期没走完 = 半根"));
    // 方向读数卡照出(固定按日 K 算,与档位无关)
    assert.match(t, /方向读数 · 条件命中率/);
    assert.match(t, /收盘在 20 日均线上方 最新一根满足 60% 次日上涨率 · n=40/);
    // 缺口与来源走跨期那套
    for (const g of GAPS_MULTI) assert.ok(t.includes(g), `缺口缺:${g}`);
    assert.ok(t.includes(`来源:${SOURCE_MULTI}`));
    // 本期没走完 → 「数字还会变」
    const t2 = textOf(r.html(TpoView, { r: { ...MULTI, settled: false } }));
    assert.match(t2, /本期未收完 —— 数字还会变,本次结果不缓存/);
    assert.match(t2, /收完没有 本期未收完/);
  });
});

test("分布视图:缺口行照画空行,缺口读数按连续段求和;盘中未收完写明「数字还会变」", async () => {
  await withRenderer(async (r) => {
    const { TpoView } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const html = r.html(TpoView, { r: GAPPED });
    const t = textOf(html);
    assert.match(html, /aria-label="TPO 网格:6 行价格桶 × 6 列时间桶"/);
    assert.ok(t.includes("缺口 1 段 · 1 行 如行 2–2(0 字母的连续价格桶)"));
    assert.ok(t.includes("网格 6 行 × 6 列 字母共 10 个;当日 6 根 K 线"));
    assert.ok(t.includes("POC(字母最多的价格桶) 10.35 元(4 字母) 桶 10.3 ~ 10.4;并列取离当日中点最近"));
    assert.ok(t.includes("价值区域(VAL ~ VAH) 10.3 ~ 10.6 元(7 字母) 覆盖 70% 字母(目标 7 个,70% 向上取整);行 3–5"));
    assert.ok(t.includes("价格桶宽 0.1 元(自动) 网格原点 10;0.1 × 6 行"));
    assert.ok(t.includes("HVN / LVN 1 行 / 0 行"));
    assert.ok(t.includes(GAPPED.summary));

    const t2 = textOf(r.html(TpoView, { r: { ...TPO, settled: false } }));
    assert.match(t2, /盘中未收完 —— 数字还会变,本次结果不缓存/);
  });
});

test("分布视图:窗口外 / 没算出来写原因不画网格;方向读数没给出照实说;缺口清单照列", async () => {
  await withRenderer(async (r) => {
    const { TpoView } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const t = textOf(r.html(TpoView, { r: OFF }));
    assert.match(t, /这一项没算出来:分布没取到\(2026-09-01 不在腾讯分钟线窗口里\)/, "异常类名被 cleanReason 去掉");
    assert.doesNotMatch(t, /TPO 网格/, "没算出来时网格不画");
    assert.doesNotMatch(t, /POC\(字母最多的价格桶\)/, "没算出来时分布读数不画");
    assert.match(t, /方向读数 · 条件命中率 没给出:原因没给 —— 不拿 0 冒充;算式与样本数见 calc\/SPEC\.md §2e/, "方向读数没给出也照实说");
    assert.ok(t.includes("北交所不支持(腾讯分钟线为空)"), "缺口清单照列");
    assert.ok(t.includes(`来源:${SOURCE}`));
  });
});

test("方向读数没取到:如实写明原因、分布读数照出;有信封没条件(根数不足)也一样不拿 0 冒充", async () => {
  await withRenderer(async (r) => {
    const { TpoView } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const broke = { ...TPO, direction: null, direction_error: DIR_ERR };
    const t = textOf(r.html(TpoView, { r: broke }));
    assert.match(t, /方向读数 · 条件命中率 没给出:日 K 线没取到\(RuntimeError\): 腾讯 K 线三个入口均不可用 —— 不拿 0 冒充;算式与样本数见 calc\/SPEC\.md §2e/);
    assert.ok(t.includes("POC(字母最多的价格桶) 10.225 点"), "方向读数是缺口,分布照出");
    // direction 有信封但没条件(根数不足 → not_meaningful):行里写 calc 的原因
    const thin = { ...TPO, direction: { status: "not_meaningful", reason: "只有 3 根日 K,条件命中率不成形" } };
    const t2 = textOf(r.html(TpoView, { r: thin }));
    assert.match(t2, /没给出:只有 3 根日 K,条件命中率不成形 —— 不拿 0 冒充/);
    assert.doesNotMatch(t2, /60% 次日上涨率/, "没条件时不摆旧数字");
  });
});

/* ────────────────────────── AI 上下文与口径常量 ────────────────────────── */

test("AI 上下文:分布读数 + 方向读数与缺口,建议问题是解读框架;口径常量对得上页面数字", async () => {
  await withRenderer(async (r) => {
    const { tpoSummary, TPO_CALIBER, TPO_SUGGESTIONS } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const s = tpoSummary(TPO);
    assert.ok(s.includes(`四度空间(TPO):sh000001 ${ANCHOR} · m5 分钟。`));
    assert.ok(s.includes(TPO.summary));
    assert.ok(s.includes("- POC:10.225 点(字母 5 个;桶 10.2 ~ 10.25)"));
    assert.ok(s.includes("- 价值区域:VAL 10 ~ VAH 10.4 点(32 字母,覆盖 72.7%)"));
    assert.ok(s.includes("- IB(首 30 分钟):9.8 ~ 10.6 点(6 根)"));
    assert.ok(s.includes("- 当日高低:10.6 / 9.8 点;时段 09:35 ~ 10:00"));
    // 方向读数进上下文:条件 + 是否满足 + 命中率 + 样本数;样本不足报空;收尾一句口径
    assert.ok(s.includes("- 方向读数 = 条件命中率(条件 + 最新一根是否满足 + 历史同结构日子的次日上涨率 + 样本数;窗口 2026-04-13..2026-10-09,最少样本 30;算式见 calc/SPEC.md §2e):"));
    assert.ok(s.includes("- 收盘在 20 日均线上方:最新一根满足;历史次日上涨率 60%(样本 40)"));
    assert.ok(s.includes("- 收盘创前 20 日新高:最新一根不满足;历史次日上涨率 报空(样本 12,不足最少样本 30)"));
    assert.ok(s.includes("- 连续三根收涨:最新一根满足;历史次日上涨率 52%(样本 31)"));
    assert.ok(s.includes("- 收盘在当日区间上三分之一:最新一根不满足;历史次日上涨率 报空(样本 0,不足最少样本 30)"));
    assert.ok(s.includes("- 方向读数是历史频率读数,不是预测模型,不构成买卖建议。"));
    assert.ok(s.includes("- 桶宽 0.05 点(自动);网格 17 行 × 6 列;字母共 44 个;6 根 K 线"));
    assert.ok(s.includes("- HVN 6 行 · LVN 6 行 · 缺口 0 段(0 行)"));
    assert.ok(s.includes("- 当日已收完"));
    assert.ok(s.includes(`时效:${TIMELINESS}`));
    assert.ok(s.includes(`缺口:${GAPS.join(";")}`));
    assert.doesNotMatch(s, /买入|卖出|目标价|推荐|建仓|加仓|减仓/, "上下文不带荐股措辞");

    // 日档:跨期口径的 summary 行(IB 首根、窗口高低、末根收完)
    const ms = tpoSummary(MULTI);
    assert.ok(ms.includes("四度空间(TPO):sh000001 2026-12-04 · 日 K。"));
    assert.ok(ms.includes(MULTI.summary));
    assert.ok(ms.includes("- IB(首根 K 线高低):10 ~ 10.5 点(1 根)"));
    assert.ok(ms.includes("- 窗口高低:10.9 / 10 点;周期 2026-11-30 ~ 2026-12-04"));
    assert.ok(ms.includes("- 末根已收完"));
    assert.doesNotMatch(ms, /买入|卖出|目标价|推荐|建仓|加仓|减仓/);

    const off = tpoSummary(OFF);
    assert.ok(off.includes("没算出来:分布没取到(2026-09-01 不在腾讯分钟线窗口里)"));
    assert.ok(off.includes("- 方向读数(条件命中率)没给出:原因没给 —— 不拿 0 冒充。"));
    const dirFail = tpoSummary({ ...TPO, direction: null, direction_error: DIR_ERR });
    assert.ok(dirFail.includes(`- 方向读数(条件命中率)没给出:日 K 线没取到(RuntimeError): 腾讯 K 线三个入口均不可用 —— 不拿 0 冒充。`));
    assert.doesNotMatch(off, /买入|卖出|目标价|推荐/);

    for (const part of ["桶宽", "POC", "价值区域", "IB", "HVN / LVN", "缺口", "320 根", "不复权", "首根 K 线高低", "条件命中率", "640 根", "前复权"]) {
      assert.ok(TPO_CALIBER.includes(part), `口径缺:${part}`);
    }
    assert.equal(TPO_SUGGESTIONS.length, 4);
    assert.ok(TPO_SUGGESTIONS.some((q: string) => q.includes("POC 在当日高低点之间什么位置")));
    for (const q of TPO_SUGGESTIONS) assert.doesNotMatch(q, /买入|卖出|目标价|推荐|建仓|加仓|减仓/, "建议问题是解读框架,不是买卖建议");
  });
});

/* ────────────────────────── 个股范围:公告(综合信息) ────────────────────────── */

const ANN: Announcement[] = [
  { date: "2026-10-08", title: "关于2026年第三季度报告的公告", type: "季报", url: "" },
  { date: "2026-09-30", title: "简式权益变动报告书", type: "股东变动", url: "" },
];

test("个股范围公告列表:取数中 / 没取到 / 没给条目 / 还没给代码 / 有条目,五种样子各写各的;缺就说缺,不摆 0 条", async () => {
  await withRenderer(async (r) => {
    const { StockNotesView } = await r.load(`${TDIR}/StockNotes.tsx`);
    const t = (notes: unknown) => textOf(r.html(StockNotesView, { notes }));

    const idle = t({ state: "idle" });
    assert.ok(idle.includes("近期公告"));
    assert.ok(idle.includes("还没认出一只沪深股票,没取公告"));

    const loading = t({ state: "loading" });
    assert.match(loading, /公告加载中…/);
    assert.doesNotMatch(loading, /0 条/, "取数中不摆「0 条」");

    const failed = t({ state: "failed", why: "取数失败:巨潮没连上" });
    assert.ok(failed.includes("公告这次没取到:取数失败:巨潮没连上"), "没取到写明原因");
    assert.ok(failed.includes("不代表没有公告,可点右上角刷新重试"));

    const empty = t({ state: "done", items: [] });
    assert.ok(empty.includes("巨潮这次没给公告条目(可能 orgId 没解析到,也可能近期确实没有)"));
    assert.ok(empty.includes("不当成「没有公告」"), "空列表不冒充「没有公告」");

    // 有条目:日期 + 标题 + 类型逐条摆出来,读的人看得见 AI 拿着什么
    const done = t({ state: "done", items: ANN });
    assert.ok(done.includes("2026-10-08 关于2026年第三季度报告的公告 季报"));
    assert.ok(done.includes("2026-09-30 简式权益变动报告书 股东变动"));
    assert.ok(done.includes("这次取到 2 条;AI 上下文里就是这几条。"));
    assert.ok(done.includes("巨潮公开披露的标题与日期"), "写明只有标题,数字以原文为准");
    assert.ok(done.includes("不是信号"), "公告与分布都只是已发生的事");
  });
});

test("个股范围的建议问题:三套结合公告读已发生的分布;大盘那套四条原样不动", async () => {
  await withRenderer(async (r) => {
    const { TPO_SUGGESTIONS, TPO_STOCK_SUGGESTIONS } = await r.load(`${TDIR}/TpoPanel.tsx`);
    assert.equal(TPO_STOCK_SUGGESTIONS.length, 3);
    assert.ok(TPO_STOCK_SUGGESTIONS.some((q: string) => q.includes("结合近期公告看这段分布")));
    assert.ok(TPO_STOCK_SUGGESTIONS.every((q: string) => q.includes("公告") || q.includes("分布")), "个股建议把公告与分布挂上钩");
    for (const q of [...TPO_SUGGESTIONS, ...TPO_STOCK_SUGGESTIONS]) {
      assert.doesNotMatch(q, /买入|卖出|目标价|推荐|建仓|加仓|减仓/, "建议问题是解读框架,不是买卖建议");
    }
    // 大盘那套没被个股这套顶掉
    assert.equal(TPO_SUGGESTIONS.length, 4);
    assert.ok(TPO_SUGGESTIONS.some((q: string) => q.includes("IB 区间高低和 POC 的关系")));
  });
});

test("个股范围的 AI 上下文:分布读数(带方向读数)在前、公告标题与日期在后;公告没取到也照实说,不静默丢掉", async () => {
  await withRenderer(async (r) => {
    const { tpoAiContext, tpoSummary } = await r.load(`${TDIR}/TpoPanel.tsx`);
    const { stockNotesSummary } = await r.load(`${TDIR}/StockNotes.tsx`);

    // 大盘:不传公告段 = 只有分布读数(与个股改造前逐字一样)
    assert.equal(tpoAiContext(TPO), tpoSummary(TPO));
    assert.equal(stockNotesSummary({ state: "idle" }), "", "大盘范围没有公告段");

    // 公告段:标题 + 日期 + 类型;末尾把「事后对照、不是买卖建议」说清楚
    const s = stockNotesSummary({ state: "done", items: ANN });
    assert.ok(s.includes("近期公告(巨潮公开披露,只给标题与日期"));
    assert.ok(s.includes("- 2026-10-08 关于2026年第三季度报告的公告(季报)"));
    assert.ok(s.includes("- 2026-09-30 简式权益变动报告书(股东变动)"));
    assert.ok(s.includes("不预示后续走势、不构成买卖建议"));

    // 拼起来:个股分布读数(带缺口那段夹具)在前,公告在后;「不是信号」的口径跟着一起进上下文
    const ctx = tpoAiContext(GAPPED, s);
    assert.ok(ctx.startsWith(tpoSummary(GAPPED)), "分布读数原样在前");
    assert.ok(ctx.includes("- POC:10.35 元(字母 4 个;桶 10.3 ~ 10.4)"));
    assert.ok(ctx.includes("- 方向读数 = 条件命中率"), "方向读数跟着分布一起进上下文");
    assert.ok(ctx.includes("- 收盘在 20 日均线上方:最新一根满足;历史次日上涨率 60%(样本 40)"));
    assert.ok(ctx.includes("关于2026年第三季度报告的公告"));
    assert.ok(ctx.includes(NOTE));

    // 缺公告的三种样子都写进上下文,告诉模型别当成「没有公告」作答
    for (const n of [{ state: "loading" }, { state: "failed", why: "取数失败:巨潮没连上" }, { state: "done", items: [] }]) {
      const line = stockNotesSummary(n);
      assert.ok(line.includes("近期公告"), `缺公告也要说出来:${JSON.stringify(n)}`);
      assert.ok(line.includes("别当成「没有公告」") || line.includes("不当成「没有公告」"), `要顶住「没取到 = 没有」:${JSON.stringify(n)}`);
      assert.ok(tpoAiContext(GAPPED, line).includes(line), "缺公告的那段也进上下文");
    }

    // 这页没有个人数据:上下文里既不出现荐股措辞,也不出现持仓 / 成本 / 盈亏 / 金额
    for (const c of [ctx, s, tpoAiContext(GAPPED)]) {
      assert.doesNotMatch(c, /买入|卖出|目标价|推荐|建仓|加仓|减仓/);
      assert.doesNotMatch(c, /持仓|成本|盈亏|金额/);
    }
  });
});

/* ────────────────────────── 代码归一与请求契约 ────────────────────────── */

test("代码归一:cnTpoSymbol 与取数层 get_prefix 同一套号段规则;北交所、港美股、认不出的写法一律 null", () => {
  assert.equal(cnTpoSymbol("600519"), "sh600519");
  assert.equal(cnTpoSymbol("000001"), "sz000001", "000001 不在沪指数白名单 → 深市(平安银行)");
  assert.equal(cnTpoSymbol("000300"), "sh000300", "沪深300 在沪指数白名单");
  assert.equal(cnTpoSymbol("000905"), "sh000905");
  assert.equal(cnTpoSymbol("399006"), "sz399006");
  assert.equal(cnTpoSymbol("510300"), "sh510300");
  assert.equal(cnTpoSymbol("SH600519"), "sh600519");
  assert.equal(cnTpoSymbol("sh000001"), "sh000001");
  assert.equal(cnTpoSymbol("600519.SH"), "sh600519");
  assert.equal(cnTpoSymbol("000300.xshg"), "sh000300");
  assert.equal(cnTpoSymbol("399001.xshe"), "sz399001");
  for (const bad of ["920001", "430047", "830799", "bj920001", "600519.bj", "AAPL", "60051", "", "sh00000x", undefined]) {
    assert.equal(cnTpoSymbol(bad), null, `应为 null:${String(bad)}`);
  }
});

test("请求契约:tpo_profile 的查询串按存在与否逐个带;日 / 周 / 月档原样进 period;刷新带 refresh=1", async () => {
  const urls: string[] = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.tpoProfile({});
    await backend.tpoProfile({ symbol: "sh000001" });
    await backend.tpoProfile({ symbol: "sz300308", day: "2026-10-09", period: "m15", refresh: true });
    await backend.tpoProfile({ symbol: "sh000001", period: "day" });
    await backend.tpoProfile({ symbol: "sh000001", period: "month" });
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(urls.length, 5);
  assert.equal(urls[0], "/api/view/tpo_profile", "什么参数都不带时不画蛇添足加 ?");
  assert.equal(urls[1], "/api/view/tpo_profile?symbol=sh000001");
  assert.equal(urls[2], "/api/view/tpo_profile?symbol=sz300308&day=2026-10-09&period=m15&refresh=1");
  assert.equal(urls[3], "/api/view/tpo_profile?symbol=sh000001&period=day", "日档原样进 period");
  assert.equal(urls[4], "/api/view/tpo_profile?symbol=sh000001&period=month");
});
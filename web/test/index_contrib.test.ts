// 指数贡献分页:用夹具渲染 IndexContribView,断言用户看得到什么 —— 失真读数、贡献榜两头、停牌与缺记「缺」不填 0。
// 字段照 web/src/verticals/finance/shortline/viewTypes.ts(与后端 index_contrib.ts 同构)。
import assert from "node:assert/strict";
import test from "node:test";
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
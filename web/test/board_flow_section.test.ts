// 盯盘 · 行业资金流一段:快照时效写在段头(北京时间时刻 · 已过几分钟 · 复用还是现取),
// 缺的记「缺」不填 0;AI 页面上下文只给板块级事实;不给 flow 时这一段不渲染。
import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import type { BoardFlowResult } from "../src/verticals/finance/shortline/viewTypes.ts";
import type { WatchView } from "../src/verticals/finance/shortline/watchTypes.ts";

const DIR = "/src/verticals/finance/shortline";
const noop = () => {};

const FLOW: BoardFlowResult = {
  available: true, reason: null, board_count: 496, listed: 12,
  top_in: [
    { rank: 1, code: "BK1036", name: "半导体", main_net: 1.2e9, main_pct: 2.1, change_pct: 3.2 },
    { rank: 2, code: "BK0475", name: "银行", main_net: 8e8, main_pct: 1.0, change_pct: 0.8 },
  ],
  top_out: [
    { rank: 1, code: "BK0473", name: "钢铁", main_net: -3.2e8, main_pct: -1.1, change_pct: -1.8 },
    { rank: 2, code: "BK0421", name: "地产", main_net: -1.5e8, main_pct: -0.6, change_pct: -1.2 },
  ],
  snapshot: { fetched_at: "2026-10-12T02:01:20.000Z", clock: "10:01", age_minutes: 3, cached: false },
  summary: "行业资金流今日榜:读到主力净额的板块 12 个(上游共 496 个),流入居前:半导体 +12.0 亿、银行 +8.0 亿。",
  note: "主力净额 = 东财口径的主力净流入(元);主力净额没读到的板块不进榜(记「缺」,不填 0)。",
  timeliness: "东财资金流页面本身有分钟级延迟;快照 15 分钟内复用(页面刷新不强制重取),refresh=1 强制现取。",
  generated_at: "2026-10-12T02:04:20.000Z", gaps: [], source: "东财板块资金流今日榜(em_board_fund_flow:行业 · 主力净额降序)",
};

const W: WatchView = {
  date: "2026-10-12", clock: "10:04:20", phase: "morning", phase_label: "上午连续竞价", trading_day: true, detecting: true, poll_ms: 3000, quote_day: "2026-10-12",
  holdings: [], watchlist: [], ladder: null, turnover: null, bigcap: null, alerts: [], notes: ["行情这一轮有 1 批没取到,稍后自动重试"],
  rules: { surge_pct: 1.5, window_min: 3, cooldown_min: 5 }, source: "腾讯实时行情",
};

const viewProps = { v: W, threshold: 1.5, scope: "all" as const, ladderMin: 1 as const, onThreshold: noop, onScope: noop, onLadderMin: noop, error: null };

test("资金流一段:流入流出各前十;快照时效在段头;红涨绿跌;口径与刷新入口", async () => {
  await withRenderer(async (r) => {
    const { BoardFlowSection } = await r.load(`${DIR}/BoardFlowSection.tsx`);
    const html = r.html(BoardFlowSection, { st: { state: "done", data: FLOW }, onRefresh: noop });
    const t = textOf(html);
    assert.match(t, /行业资金流\(今日榜\)/);
    assert.match(t, /口径/, "口径按钮在(点开看说明)");
    assert.match(t, /快照 北京时间 10:01 · 已过 3 分钟 · 现取/, "时效写在段头");
    assert.match(t, /流入前十\(主力净额最大\)/);
    assert.match(t, /流出前十\(主力净额最小\)/);
    assert.match(t, /# 板块 主力净额 净占比 板块涨跌/);
    assert.match(t, /1 半导体 BK1036 12 亿 \+2\.10% \+3\.20% 2 银行 BK0475 8 亿 \+1\.00% \+0\.80%/);
    assert.match(t, /1 钢铁 BK0473 -3\.2 亿 -1\.10% -1\.80%/);
    assert.match(t, /分钟级延迟/, "源自带的延迟声明在");
    assert.match(t, /刷新/);
    assert.match(html, /text-danger">12 亿/);
    assert.match(html, /text-success">-3\.2 亿/, "红涨绿跌");
    assert.doesNotMatch(t, /这一项没算出来/);
  });
});

test("资金流一段:加载中、没取到给重试、静默重读失败留旧内容并标注、算不出来写原因和缺口", async () => {
  await withRenderer(async (r) => {
    const { BoardFlowSection } = await r.load(`${DIR}/BoardFlowSection.tsx`);
    assert.match(textOf(r.html(BoardFlowSection, { st: { state: "loading" }, onRefresh: noop })), /资金流快照加载中/);
    const failed = textOf(r.html(BoardFlowSection, { st: { state: "failed", why: "超时" }, onRefresh: noop }));
    assert.match(failed, /这次没取到:超时。不代表没有,点刷新重试/);
    assert.match(failed, /重试/);
    const stale = textOf(r.html(BoardFlowSection, {
      st: { state: "done", data: { ...FLOW, snapshot: { ...FLOW.snapshot, cached: true } }, stale: "超时" }, onRefresh: noop,
    }));
    assert.match(stale, /最近一次刷新没取到:超时。下面是上一次取到的内容/);
    assert.match(stale, /复用 15 分钟内快照/, "复用快照照实说");
    assert.match(stale, /半导体/, "旧内容留着");
    const off = textOf(r.html(BoardFlowSection, {
      st: { state: "done", data: { ...FLOW, available: false, reason: "资金流榜没取到或榜是空的(缺口 1 项)", listed: 0, top_in: [], top_out: [], gaps: ["行业资金流今日榜没取到(东财页面打不开)"] } }, onRefresh: noop,
    }));
    assert.match(off, /这一项没算出来:资金流榜没取到或榜是空的\(缺口 1 项\)/);
    assert.match(off, /⚠️ 行业资金流今日榜没取到\(东财页面打不开\)/);
    assert.match(off, /来源:东财板块资金流今日榜/);
    assert.doesNotMatch(off, /流入前十/);
  });
});

test("AI 上下文:给了资金流数据才多这一行(板块级事实 + 时效 + 口径);LiveView 给了 flow 才渲染这一段", async () => {
  await withRenderer(async (r) => {
    const { LiveView, liveSummary } = await r.load(`${DIR}/LiveTab.tsx`);
    const withFlow = liveSummary(W, FLOW);
    assert.match(withFlow, /行业资金流今日榜\(快照 北京时间 10:01 · 已过 3 分钟 · 现取\)/);
    assert.match(withFlow, /流入前五:1\.半导体 主力净额 12 亿\(净占比 \+2\.10%,板块 \+3\.20%\);2\.银行 主力净额 8 亿/);
    assert.match(withFlow, /流出前五:1\.钢铁 主力净额 -3\.2 亿/);
    assert.match(withFlow, /口径:主力净额 = 东财口径的主力净流入/);
    assert.match(withFlow, /时效:东财资金流页面本身有分钟级延迟/);
    assert.ok(!liveSummary(W).includes("行业资金流"), "没给资金流数据时上下文里不提");
    assert.ok(liveSummary(W, { ...FLOW, available: false, reason: "榜是空的" }).includes("没取到:榜是空的"), "没取到说原因,不沉默");
    assert.ok(!liveSummary(W, FLOW).includes("平安银行"), "资金流行不夹带别的名单");

    const t = textOf(r.html(LiveView, { ...viewProps, flow: { st: { state: "done", data: FLOW }, onRefresh: noop } }));
    assert.match(t, /行业资金流\(今日榜\)/);
    assert.match(t, /快照 北京时间 10:01/);
    assert.match(t, /⚠️ 行情这一轮有 1 批没取到,稍后自动重试/, "原有缺口照旧渲染");
    const t2 = textOf(r.html(LiveView, viewProps));
    assert.ok(!t2.includes("行业资金流"), "不给 flow 时这一段不渲染,原有页面照旧");
  });
});
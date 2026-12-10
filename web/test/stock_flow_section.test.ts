// 盯盘 · 资金流向 / 个股资金流一段:快照时效写在段头(北京时间时刻 · 已过几分钟 · 复用还是现取)、
// 流入流出各前十、停牌与缺行业打标不留空、缺的记「缺」不填 0;AI 上下文只给个股级事实(含缺口)。
// 夹具见 test/fixtures/stock-flow.json(形状照后端 StockFlowResult)。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import type { StockFlowResult } from "../src/verticals/finance/shortline/viewTypes.ts";

const DIR = "/src/verticals/finance/shortline";
const noop = () => {};
const FX = JSON.parse(readFileSync(new URL("./fixtures/stock-flow.json", import.meta.url), "utf8")) as StockFlowResult;

test("个股资金流:流入流出各前十;快照时效在段头;红涨绿跌;口径与刷新入口都在", async () => {
  await withRenderer(async (r) => {
    const { StockFlowSection } = await r.load(`${DIR}/StockFlowSection.tsx`);
    const html = r.html(StockFlowSection, { st: { state: "done", data: FX }, onRefresh: noop });
    const t = textOf(html);
    assert.match(t, /个股资金流\(主力净额榜\)/);
    assert.match(t, /口径/, "口径按钮在(点开看说明)");
    assert.match(t, /快照 北京时间 10:06 · 已过 2 分钟 · 现取/, "时效写在段头");
    assert.match(t, /流入榜读到 100 只 · 流出榜读到 100 只/);
    assert.match(t, /流入前十\(主力净额最大\)/);
    assert.match(t, /流出前十\(主力净额最小\)/);
    assert.match(t, /# 名称 行业 主力净额 净占比 涨跌幅 成交额/);
    // 流入榜:主力净额(亿)· 净占比 · 涨跌幅 · 成交额
    assert.match(t, /1 贵州茅台 600519 白酒Ⅱ 8\.2 亿 \+3\.10% \+1\.20% 26 亿/);
    assert.match(t, /2 宁德时代 300750 电池 5\.4 亿 \+2\.20% -0\.80% 24 亿/, "主力净额是正的,当日跌也照实写");
    // 净占比没读到 → 「—」,不写 0
    assert.match(t, /3 紫金矿业 601899 工业金属 3\.1 亿 — \+2\.40% 15 亿/);
    // 停牌 / 无报价:打「无报价」标,涨跌幅与成交额记「缺」
    assert.match(t, /4 比亚迪 002594 无报价 汽车整车 2\.8 亿 \+1\.40% — —/);
    // 行业没读到:打「缺行业」标,不留空
    assert.match(t, /5 金山办公 688111 缺行业 1\.9 亿 \+0\.90% \+3\.60% 9 亿/);
    // 流出榜
    assert.match(t, /1 中国平安 601318 保险Ⅱ -6\.4 亿 -2\.60% -1\.90% 18 亿/);
    // 红涨绿跌(现有 token 类)
    assert.match(html, /text-danger">8\.2 亿/);
    assert.match(html, /text-success">-6\.4 亿/, "红涨绿跌");
    // 时效声明 + 缺口 + 来源
    assert.match(t, /分钟级延迟/);
    assert.match(t, /⚠️ 东财行业名\(f100\)有 1 只没读到:688111\(记「缺」,不填 0\)/);
    assert.match(t, /⚠️ 比亚迪这一轮没有行情\(停牌或无报价\)/);
    assert.match(t, /来源:东财个股主力净额榜/);
    assert.match(t, /刷新/);
    assert.doesNotMatch(t, /这一项没算出来/);
  });
});

test("个股资金流:加载中、没取到给重试、静默重读失败留旧内容并标注、算不出来写原因;一头失败另一头仍显示", async () => {
  await withRenderer(async (r) => {
    const { StockFlowSection } = await r.load(`${DIR}/StockFlowSection.tsx`);
    assert.match(textOf(r.html(StockFlowSection, { st: { state: "loading" }, onRefresh: noop })), /个股资金流快照加载中/);
    const failed = textOf(r.html(StockFlowSection, { st: { state: "failed", why: "超时" }, onRefresh: noop }));
    assert.match(failed, /这次没取到:超时。不代表没有,点刷新重试/);
    assert.match(failed, /重试/);
    const stale = textOf(r.html(StockFlowSection, {
      st: { state: "done", data: { ...FX, snapshot: { ...FX.snapshot, cached: true } }, stale: "超时" }, onRefresh: noop,
    }));
    assert.match(stale, /最近一次刷新没取到:超时。下面是上一次取到的内容/);
    assert.match(stale, /复用 5 分钟内快照/, "复用窗口照实说:端点缓存 5 分钟,不是板块那段的 15 分钟");
    assert.match(stale, /贵州茅台/, "旧内容留着");
    // 只缺一头:流出榜空着,流入榜照旧显示(取不到的写明原因,不显示成 0)
    const oneSide = textOf(r.html(StockFlowSection, {
      st: {
        state: "done",
        data: { ...FX, listed_out: 0, top_out: [], summary: "个股主力净额榜:流入榜读到 100 只;流出榜这一轮没读到。", gaps: [...FX.gaps, "流出榜这一轮超时:东财页面打不开"] },
        onRefresh: noop,
      },
    }));
    assert.match(oneSide, /流入榜读到 100 只 · 流出榜读到 0 只/);
    assert.match(oneSide, /流入前十\(主力净额最大\)/, "另一头照旧显示");
    assert.match(oneSide, /这一头没读到。/);
    assert.match(oneSide, /⚠️ 流出榜这一轮超时:东财页面打不开/);
    // 整榜没算出来:写原因,两张表都不画
    const offData: StockFlowResult = { ...FX, available: false, reason: "主力净额榜没取到或榜是空的(缺口 1 项)", top_in: [], top_out: [], gaps: ["主力净额榜没取到(东财页面打不开)"] };
    const off = textOf(r.html(StockFlowSection, { st: { state: "done", data: offData }, onRefresh: noop }));
    assert.match(off, /这一项没算出来:主力净额榜没取到或榜是空的\(缺口 1 项\)/);
    assert.match(off, /⚠️ 主力净额榜没取到\(东财页面打不开\)/);
    assert.doesNotMatch(off, /流入前十/, "整榜没算出来时不画两张表");
  });
});

test("AI 上下文:个股资金流只给板块级以外的事实 —— 时效、流入流出前五、口径、时效声明、缺口", async () => {
  await withRenderer(async (r) => {
    const { stockFlowLine } = await r.load(`${DIR}/StockFlowSection.tsx`);
    assert.equal(stockFlowLine(null), null, "没给数据就不登记这一段");
    const s = stockFlowLine(FX)!;
    assert.match(s, /个股资金流榜\(快照 北京时间 10:06 · 已过 2 分钟 · 现取\)/);
    assert.match(s, /流入前五:1\.贵州茅台\(600519\) 主力净额 8\.2 亿\(净占比 \+3\.10%,当日 \+1\.20% · 白酒Ⅱ\)/);
    assert.match(s, /4\.比亚迪\(002594\)[^\n]*· 无报价/, "停牌 / 无报价照实说,不当 0");
    assert.match(s, /5\.金山办公\(688111\)[^\n]*行业没读到/, "缺行业标出来");
    assert.match(s, /流出前五:1\.中国平安\(601318\) 主力净额 -6\.4 亿/);
    assert.match(s, /覆盖:流入榜读到 100 只,流出榜读到 100 只/);
    assert.match(s, /口径:主力净额 = 超大单 \+ 大单净流入\(元,东财 f62\)/);
    assert.match(s, /时效:东财资金流页面本身有分钟级延迟/);
    assert.match(s, /缺口:东财行业名\(f100\)有 1 只没读到:688111/, "缺口给全,不让 AI 当全量");
    assert.doesNotMatch(s, /平安银行|浮动盈亏|持仓/, "资金流榜不夹带持仓与别的名单");
    const off = stockFlowLine({ ...FX, available: false, reason: "榜是空的" })!;
    assert.match(off, /个股资金流榜没取到:榜是空的\(快照 北京时间 10:06 · 已过 2 分钟 · 现取\)/);
  });
});
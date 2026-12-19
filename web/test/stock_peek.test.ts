// 跨榜单个股抽屉(TSP 工作包 4):盯盘 · 资金流向 · 个股列表里点一只票,开抽屉看公开行情(K 线,展开才取)
// 与东财 F10 公开披露(公司档案);Esc / 关闭按钮回原页,列表原地不动。
// 🔴 不读持仓 / 成交 / 成本台账,AI 上下文也不夹带个人数字;symbol=null 什么都不渲染;
// 认不出的代码当场说认不出 —— 两张卡都不挂载,一个请求都不发。
// SSR 只渲染首屏(useEffect 不跑):Esc、焦点归还、点行开抽屉、A 切 B 后 A 晚回不展示,按仓库约定在真浏览器里核。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";
import type { StockFlowResult } from "../src/verticals/finance/shortline/viewTypes.ts";
import type { StockDossierResult } from "../src/verticals/finance/lib/stockDossier.ts";
import type { IndicatorReadings } from "../src/verticals/finance/lib/indicators.ts";

const DRAWER = "/src/verticals/finance/components/StockPeekDrawer.tsx";
const DIR = "/src/verticals/finance/shortline";
const noop = () => {};
const FX = JSON.parse(readFileSync(new URL("./fixtures/stock-flow.json", import.meta.url), "utf8")) as StockFlowResult;

/** 抽屉垫上 AiPageProvider 再渲染(useAiPage 在 DEV 没 provider 会直接炸;和 board_flow_section.test.ts 同一垫法) */
async function drawerHtml(r: Renderer, symbol: string | null): Promise<string> {
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const { StockPeekDrawer } = await r.load(DRAWER);
  const Host = () => createElement(AiPageProvider, null, createElement(StockPeekDrawer, { symbol, onClose: noop }));
  return r.html(Host, {});
}

/** 公司档案夹具(公开披露口径):数字照抄源给原值,和 DossierView / dossierSummary 的读法对得上 */
const DOSSIER: StockDossierResult = {
  symbol: "600519", name: "贵州茅台", industry: "白酒Ⅱ", list_date: "2001-08-27",
  total_shares: 1256197800, float_shares: 1256197800, market_cap: 2.13e12, float_market_cap: 2.13e12,
  concepts: [{ name: "白酒", code: "BK0475", change_pct: 1.23, lead: "600519" }],
  business: [{ period: "2025-06-30", split: "按产品", item: "茅台酒", revenue: 8.9e10, share: 0.92, gross_margin: 0.91 }],
  business_periods: ["2025-06-30"],
  holders: { period: "2025-06-30", rows: [{ rank: 1, name: "贵州茅台集团", shares: 5.4e8, ratio: 43.1, change: "不变", holder_type: "国家" }] },
  free_holders: { period: "2025-06-30", rows: [] },
  fetched_at: "2026-12-18T02:06:00Z", cached: false, generated_at: "2026-12-18T02:06:00Z",
  gaps: [], sources: ["东财 F10"],
};

/** 走势读数夹具:均线 / RSI 的键照 MA_WINDOWS、RSI_WINDOWS */
const READINGS: IndicatorReadings = {
  symbol: "600519", date: "2026-12-18", periodLabel: "日线", adjustLabel: "前复权",
  ma: { "5": 1432.1, "10": 1428.7, "20": 1420.3, "60": 1405.2 },
  macd: { dif: 3.21, dea: 2.87, bar: 0.68 },
  kdj: { k: 61.2, d: 55.4, j: 72.8 },
  rsi: { "6": 58.3, "12": 55.1, "24": 52.7 },
};

test("symbol=null:抽屉什么都不渲染(不请求、不登记)", async () => {
  await withRenderer(async (r) => {
    assert.equal(await drawerHtml(r, null), "", "null 连 dialog 壳都没有 —— 页面没打开过,就不该有请求");
  });
});

test("认不出的代码:当场说认不出 —— K 线卡 / 档案卡都不挂载(不发请求)", async () => {
  await withRenderer(async (r) => {
    const html = await drawerHtml(r, "认不出!!");
    const t = textOf(html);
    assert.match(html, /role="dialog"/);
    assert.match(html, /aria-modal="false"/, "侧面板允许访问页面与 AI,不宣称模态");
    assert.match(t, /认不出这个代码/, "认不出就直说,不装成在取数");
    assert.match(html, /aria-label="关闭个股速览"/, "关回去的入口在");
    assert.doesNotMatch(t, /公司档案|重新取/, "档案卡没挂载(挂载了就会去打东财 F10)");
    assert.doesNotMatch(t, /副图指标|周期/, "K 线卡没挂载(挂载了就会去打行情)");
  });
});

test("合法代码:dialog 语义 + 规范化代码 + 走势图展开才挂载 + 档案卡挂载即取", async () => {
  await withRenderer(async (r) => {
    const html = await drawerHtml(r, "600519.SH");
    const t = textOf(html);
    assert.match(html, /role="dialog"/);
    assert.match(html, /aria-modal="false"/);
    assert.match(html, /aria-labelledby=/, "dialog 有可达名");
    assert.match(t, /个股速览 600519/, "头部显示规范化后的代码(600519.SH → 600519)");
    assert.match(t, /不读你的持仓、成交与成本台账/, "口径声明写在头部");
    assert.match(t, /展开走势图/);
    assert.match(html, /aria-expanded="false"/, "走势图展开才挂载 —— 默认只给入口,不打行情");
    assert.doesNotMatch(t, /副图指标/, "K 线卡没挂载");
    assert.match(t, /公司档案/, "档案卡挂载(它自己会去取公开披露)");
    assert.match(html, /aria-label="关闭个股速览"/);
  });
});

test("peekContext:只拼公开事实 —— 档案 + 走势读数;对不上代码的不进;无个人成本 / 数量 / 盈亏", async () => {
  await withRenderer(async (r) => {
    const { peekContext } = await r.load(DRAWER);
    assert.equal(peekContext(null, DOSSIER, READINGS), null, "没代码就没上下文");
    assert.equal(peekContext("认不出!!", DOSSIER, READINGS), null, "认不出的代码没上下文");
    const ctx = peekContext("600519.SH", DOSSIER, READINGS)!;
    assert.match(ctx, /个股速览 600519/);
    assert.match(ctx, /【公司概况】贵州茅台\(600519\)/, "档案的公司概况进上下文");
    assert.match(ctx, /走势指标\(600519 · 前复权 · 日线 · 截至 2026-12-18 收盘\)/, "走势读数进上下文");
    assert.match(ctx, /均线:/);
    assert.doesNotMatch(ctx, /成本|盈亏|买入价|成交价|我的持仓|持仓数量|浮亏/, "公开口径,不夹带个人台账数字");
    // 换了股票,A 的档案 / 读数晚回来:对不上代码就不进 B 的上下文
    const wrong = peekContext("000001", DOSSIER, READINGS)!;
    assert.doesNotMatch(wrong, /【公司概况】|走势指标|贵州茅台/, "A 晚回的档案 / 读数不进 B 的上下文");
    assert.match(wrong, /还没到|没取到/, "没到的照实写,不冒充有");
  });
});

test("个股资金流表:给了 onPick,名称就是可点的速览按钮;没给就保持原样", async () => {
  await withRenderer(async (r) => {
    const { StockFlowSection } = await r.load(`${DIR}/StockFlowSection.tsx`);
    const withPick = r.html(StockFlowSection, { st: { state: "done", data: FX }, onRefresh: noop, onPick: noop });
    const labels = withPick.match(/aria-label="速览 [^"]+"/g) ?? [];
    assert.equal(labels.length, FX.top_in!.length + FX.top_out!.length, "一行一个速览入口");
    assert.ok(labels.includes('aria-label="速览 贵州茅台(600519)"'));
    assert.ok(labels.includes('aria-label="速览 中国平安(601318)"'), "流出榜的行同样可点");
    assert.match(textOf(withPick), /1 贵州茅台 600519/, "按钮里的可见文字和原来一样");
    const plain = r.html(StockFlowSection, { st: { state: "done", data: FX }, onRefresh: noop });
    assert.doesNotMatch(plain, /aria-label="速览/, "没接抽屉的入口就保持原样");
  });
});

// K 线副图指标:图表配置(三区、序列、配色取令牌、悬停框)与界面首帧(切换条、读数行)。
// 配置部分直接引 klineView.ts(纯函数);界面部分走 vite SSR 渲染,断言用户看得到的内容。
import assert from "node:assert/strict";
import test from "node:test";

import { indicatorReadings, macdSeries } from "../src/verticals/finance/lib/indicators.ts";
import type { ChartPalette } from "../src/verticals/finance/lib/backtestView.ts";
import { klineOption, parseKline } from "../src/verticals/finance/lib/klineView.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const P: ChartPalette = {
  text: "T", grid: "G", axis: "A", strong: "S", primary: "P", primarySoft: "PS", benchmark: "B",
  rise: "RED", fall: "GREEN", neutral: "N", tooltipBg: "TB", tooltipText: "TT",
};

type Obj = Record<string, any>;

/** 与 kline_view.test.ts 同形的工具输出:150 根、偶数收涨奇数收跌、量都有 */
function toolResult(n = 150, over: Record<string, unknown> = {}) {
  const dates = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const open = dates.map((_, i) => 10 + i);
  const close = dates.map((_, i) => (i % 2 === 0 ? 10.5 + i : 9.5 + i));
  return {
    ok: true,
    result: {
      symbol: "600519.SH", market: "a_share", market_label: "A 股", period: "day", period_label: "日线",
      adjust: "qfq", adjust_label: "前复权(等比)", source: "腾讯 K 线", fetched_at: "2026-10-08T15:31:00+08:00",
      volume_unit: "股", notes: [],
      ui_only: { series: {
        dates, open, close,
        high: close.map((c, i) => Math.max(c, open[i]!) + 1),
        low: close.map((c, i) => Math.min(c, open[i]!) - 1),
        volume: dates.map((_, i) => 1000 * (i + 1)),
        change: dates.map((_, i) => (i === 0 ? null : 0.01)),
        ma: { "5": dates.map((_, i) => (i < 4 ? null : 12)), "20": dates.map(() => null) },
      } },
      ...over,
    },
  };
}

const viewOf = (n = 150, over: Record<string, unknown> = {}) => {
  const r = parseKline(toolResult(n, over));
  assert.ok(r.ok);
  return r.view;
};

/* ────────────────────────── 图表配置 ────────────────────────── */

test("副图 MACD:量价之下多一个区;DIF/DEA/MACD柱 挂第三个区,颜色取令牌;悬停框多三行读数", () => {
  const v = viewOf();
  const o = klineOption(v, P, { indicator: "macd" }) as Obj;
  assert.equal(o.grid.length, 3);
  assert.equal(o.xAxis.length, 3);
  assert.equal(o.yAxis.length, 3);
  assert.deepEqual(o.dataZoom[0].xAxisIndex, [0, 1, 2], "缩放条带着指标区一起缩");
  const names = o.series.map((s: Obj) => s.name);
  assert.ok(names.includes("DIF") && names.includes("DEA") && names.includes("MACD柱"), names.join(","));
  const dif = o.series.find((s: Obj) => s.name === "DIF");
  assert.equal(dif.xAxisIndex, 2);
  assert.equal(dif.yAxisIndex, 2);
  assert.equal(dif.lineStyle.color, "P", "DIF 用 primary 令牌,不硬编码色值");
  assert.equal(dif.itemStyle.color, "P");
  assert.equal(o.series.find((s: Obj) => s.name === "DEA").lineStyle.color, "B");
  // 柱色随 (DIF−DEA) 的正负:红涨绿跌,0 或缺是中性
  const m = macdSeries(v.series.close);
  const bar = o.series.find((s: Obj) => s.name === "MACD柱");
  const i0 = m.bar.findIndex((x) => x !== null);
  assert.ok(i0 >= 0);
  assert.equal(bar.data[i0].itemStyle.color, m.bar[i0]! > 0 ? "RED" : m.bar[i0]! < 0 ? "GREEN" : "N");
  const html = o.tooltip.formatter([{ dataIndex: i0 }]) as string;
  for (const w of ["DIF", "DEA", "MACD柱"]) assert.ok(html.includes(w), w);
  const blob = JSON.stringify(o) + html;
  for (const w of ["买点", "卖点", "信号", "markPoint", "目标价", "金叉", "死叉"]) assert.equal(blob.includes(w), false, w);
});

test("副图 KDJ / RSI:K、D、J 与 RSI6/12/24 的序列名、配色;RSI 轴钉死 0~100", () => {
  const v = viewOf();
  const o = klineOption(v, P, { indicator: "kdj" }) as Obj;
  const kdj = ["K", "D", "J"].map((name) => o.series.find((s: Obj) => s.name === name));
  assert.ok(kdj.every(Boolean), "K/D/J 三条都在");
  assert.deepEqual(kdj.map((s) => s.lineStyle.color), ["P", "B", "S"]);
  const html = o.tooltip.formatter([{ dataIndex: 60 }]) as string;
  for (const w of ["K", "D", "J"]) assert.ok(html.includes(`opacity:.7">${w}</span>`), w);

  const o2 = klineOption(v, P, { indicator: "rsi" }) as Obj;
  const rsi = [6, 12, 24].map((w) => o2.series.find((s: Obj) => s.name === `RSI${w}`));
  assert.ok(rsi.every(Boolean), "RSI6/12/24 三条都在");
  assert.deepEqual(rsi.map((s) => s.lineStyle.color), ["P", "B", "S"]);
  assert.equal(o2.yAxis[2].min, 0);
  assert.equal(o2.yAxis[2].max, 100);
});

test("均线开关:maVisible 只叠选中的窗口;不传就全叠(旧形状不动)", () => {
  const v = viewOf();
  const o = klineOption(v, P, { maVisible: ["5", "20"] }) as Obj;
  const lines = o.series.filter((s: Obj) => /^MA\d+$/.test(String(s.name)));
  assert.deepEqual(lines.map((s: Obj) => s.name), ["MA5", "MA20"]);
  assert.deepEqual(o.legend.data, ["MA5", "MA20"]);

  const all = klineOption(v, P) as Obj;
  assert.deepEqual(all.legend.data, ["MA5", "MA20"], "不传 maVisible 全叠");
  assert.equal(all.grid.length, 2, "不给 indicator 就不画指标区,量价两区照旧");
  assert.equal(all.series.some((s: Obj) => s.name === "DIF"), false);
  assert.deepEqual(all.dataZoom[0].xAxisIndex, [0, 1]);
});

test("量取不到时:主图 + 指标区两区,指标序列挂第 1 区", () => {
  const v = viewOf(150, { volume_unit: null });
  const o = klineOption(v, P, { indicator: "kdj" }) as Obj;
  assert.equal(o.grid.length, 2);
  assert.equal(o.xAxis.length, 2);
  assert.deepEqual(o.dataZoom[0].xAxisIndex, [0, 1]);
  const k = o.series.find((s: Obj) => s.name === "K");
  assert.equal(k.xAxisIndex, 1);
  assert.equal(k.yAxisIndex, 1);
  assert.equal(o.series.some((s: Obj) => s.name === "成交量"), false);
});

/* ────────────────────────── 界面 ────────────────────────── */

test("走势卡首帧:副图指标切换条可见(MACD / KDJ / RSI),默认落在 MACD", async () => {
  await withRenderer(async (r) => {
    const { KlineCard } = await r.load("/src/verticals/finance/components/KlineCard.tsx");
    const html = r.html(KlineCard, { symbol: "600519" });
    const text = textOf(html);
    assert.ok(text.includes("走势") && text.includes("600519"));
    for (const w of ["日线", "周线", "月线", "前复权", "MACD", "KDJ", "RSI"]) assert.ok(text.includes(w), w);
    const gi = html.indexOf('aria-label="副图指标"');
    assert.ok(gi >= 0, "副图指标切换条在");
    const seg = html.slice(gi, html.indexOf("</div>", gi));
    const pressed = /<button[^>]*aria-pressed="true"[^>]*>(MACD|KDJ|RSI)</.exec(seg);
    assert.ok(pressed && pressed[1] === "MACD", `默认按下的是 MACD,实际:${pressed?.[1]}`);
    for (const w of ["MACD", "KDJ", "RSI"]) assert.ok(seg.includes(w), w);
  });
});

test("读数行:均线按钮与副图最新读数可见;样本不足写「不足」不写 0;开关状态跟着 props", async () => {
  await withRenderer(async (r) => {
    const { KlineIndicatorRow } = await r.load("/src/verticals/finance/components/KlineCard.tsx");
    // 20 根:MA / KDJ / RSI6 / RSI12 够,MACD(要 26+8)与 RSI24 不够
    const close = Array.from({ length: 20 }, (_, i) => 10 + 0.1 * i + (i % 2 ? 0.05 : 0));
    const readings = indicatorReadings({
      symbol: "600519", date: "2026-12-11", periodLabel: "日线", adjustLabel: "前复权",
      close, high: close.map((c) => c + 0.2), low: close.map((c) => c - 0.2),
    });
    const base = { maKeys: ["5", "10", "20", "60"], maOff: ["60"] as readonly string[], onToggleMa: () => {}, readings };

    const macdHtml = r.html(KlineIndicatorRow, { ...base, indicator: "macd" as const });
    const macdText = textOf(macdHtml);
    assert.ok(macdText.includes("均线"), "均线一组按钮在");
    for (const w of ["MA5", "MA10", "MA20", "MA60"]) assert.ok(macdText.includes(w), w);
    assert.ok(macdText.includes("副图 MACD(12,26,9)"), "副图标题带口径");
    assert.ok(macdText.includes("DIF 不足") && macdText.includes("DEA 不足") && macdText.includes("柱 不足"), "20 根不够 MACD,写不足");
    assert.ok(/<button[^>]*aria-pressed="true"[^>]*>MA5</.test(macdHtml), "MA5 叠着");
    assert.ok(/<button[^>]*aria-pressed="false"[^>]*>MA60</.test(macdHtml), "MA60 被收起");

    const kdjText = textOf(r.html(KlineIndicatorRow, { ...base, indicator: "kdj" as const }));
    assert.ok(kdjText.includes("副图 KDJ(9,3,3)"));
    assert.ok(kdjText.includes("K ") && kdjText.includes("D ") && kdjText.includes("J "));
    assert.ok(!kdjText.includes("不足"), "20 根够 KDJ,不该出现不足");

    const rsiText = textOf(r.html(KlineIndicatorRow, { ...base, indicator: "rsi" as const }));
    assert.ok(rsiText.includes("副图 RSI(6/12/24)"));
    assert.ok(rsiText.includes("RSI6 ") && rsiText.includes("RSI12 "));
    assert.ok(rsiText.includes("RSI24 不足"), "20 根不够 RSI24");
  });
});
// 市场云图的纯逻辑:涨跌幅 → 颜色档位(红涨绿跌、±7% 顶格、停牌灰)、行业聚合(文字榜兜底)、分组头读数与排行排序、微小矩形过滤。
// 颜色一律从 chartPalette 的令牌取(亮暗双模式跟着主题换),这里不硬编码色值;不断言画布像素。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { ChartPalette } from "../src/verticals/finance/lib/backtestView.ts";
import type { TreemapResult } from "../src/verticals/finance/shortline/viewTypes.ts";
import { withRenderer } from "./helpers/render.ts";

const DIR = "/src/verticals/finance/shortline";
// treemapScale 是纯函数(无 DOM、无 echarts),但源码里写的是 `./format` 这种不带后缀的相对 import,
// node --test 直接 import 解析不了;走 vite 的 SSR 图加载。整个文件共用一张图,省掉每个 test 起一次 server。
const SCALE = withRenderer((r) => r.load(`${DIR}/treemapScale.ts`));

const FX = JSON.parse(readFileSync(new URL("./fixtures/market-treemap.json", import.meta.url), "utf8")) as TreemapResult;

/** 令牌写成 hsl():和浏览器里读到的一致,Node 里的兜底色另测 */
const P: ChartPalette = {
  text: "T", grid: "G", axis: "A", strong: "S", primary: "P", primarySoft: "PS", benchmark: "B",
  rise: "hsl(0, 84%, 60%)", fall: "hsl(142, 71%, 45%)", neutral: "hsl(28, 8%, 22%)", tooltipBg: "TB", tooltipText: "TT",
};
const alphaOf = (color: string): number => Number(/, ([\d.]+)\)$/.exec(color)![1]);

test("云图配色:涨红跌绿、幅度越深越大、±7% 顶格;平盘是中性淡档;停牌 / 没取到是中性灰,不当 0", async () => {
  const { PCT_FULL, ZERO_ALPHA, ALPHA_MIN, depthAlpha, pctToColor } = await SCALE;
  assert.equal(pctToColor(9.98, P), "hsla(0, 84%, 60%, 1.000)", "涨停那一档顶格深红");
  assert.equal(pctToColor(-9.98, P), "hsla(142, 71%, 45%, 1.000)", "跌停那一档顶格深绿");
  assert.equal(pctToColor(20, P), pctToColor(PCT_FULL, P), "±7% 以后不再更深(20cm 也不糊成一片)");
  assert.equal(pctToColor(0, P), `hsla(28, 8%, 22%, ${ZERO_ALPHA.toFixed(3)})`, "平盘是中性淡档,不是红也不是绿");
  assert.equal(pctToColor(null, P), P.neutral, "停牌 / 没取到行情:中性灰原色,记「缺」不填 0");
  assert.equal(pctToColor(undefined, P), P.neutral);
  // 幅度越大越深,且一点点涨跌也要看得见
  const a = (v: number) => alphaOf(pctToColor(v, P));
  assert.ok(a(0.5) > 0 && a(0.5) < a(3.5) && a(3.5) < a(6.9) && a(6.9) < 1, "透明度随幅度单调加深");
  assert.equal(depthAlpha(PCT_FULL * 3), 1, "顶格就是最深的一档");
  // 2026-12-14 用户反馈浅色主题下发虚(参考云图连 +0.1% 都是实的红/绿):饱和度地板抬高 + 开方曲线快速上色
  assert.equal(depthAlpha(0), ALPHA_MIN, "地板:幅度为 0 就是最小可见深度");
  assert.ok(a(0.1) >= ALPHA_MIN && a(0.1) < a(0.5), "零点几个百分点也是实的红/绿,不是淡淡一层");
});

test("withAlpha:认 hsl / 十六进制 / rgba 三种令牌写法;认不出的原样返回,透明度夹在 0~1", async () => {
  const { withAlpha } = await SCALE;
  assert.equal(withAlpha("hsl(0, 84%, 60%)", 0.5), "hsla(0, 84%, 60%, 0.500)");
  assert.equal(withAlpha("hsla(0, 84%, 60%, 0.9)", 0.25), "hsla(0, 84%, 60%, 0.250)");
  assert.equal(withAlpha("#ef4444", 0.5), "rgba(239, 68, 68, 0.500)", "Node 里没有 document 时的兜底十六进制也认");
  assert.equal(withAlpha("rgba(1, 2, 3, 0.4)", 0.8), "rgba(1, 2, 3, 0.800)");
  assert.equal(withAlpha("RED", 0.5), "RED", "认不出的令牌原样用,别把图配色配崩");
  assert.equal(withAlpha("hsl(0, 84%, 60%)", 3), "hsla(0, 84%, 60%, 1.000)");
  assert.equal(withAlpha("hsl(0, 84%, 60%)", -1), "hsla(0, 84%, 60%, 0.000)");
});

test("行业聚合:家数、涨 / 跌 / 平、停牌分开计;面积合计;按面积从大到小", async () => {
  const { groupAggregate } = await SCALE;
  const rows = groupAggregate(FX.groups);
  assert.deepEqual(rows.map((x) => x.industry), ["银行Ⅱ", "电子", "未分组"], "面积大的排前面");
  const bank = rows[0]!;
  assert.equal(bank.board_code, "BK0475");
  assert.equal(bank.count, 3);
  assert.equal(bank.up, 2); assert.equal(bank.down, 1); assert.equal(bank.flat, 0); assert.equal(bank.suspended, 0);
  assert.equal(bank.area, 3.25e12);
  const el = rows[1]!;
  assert.equal(el.count, 6);
  assert.equal(el.up, 3); assert.equal(el.down, 1); assert.equal(el.flat, 1);
  assert.equal(el.suspended, 1, "停牌 / 无报价单独计,不混进平盘");
  assert.equal(el.area, 1.078e12);
  assert.equal(el.area_missing, 1, "面积没读到的只数记「缺」");
  const rest = rows[2]!;
  assert.equal(rest.industry, "未分组"); assert.equal(rest.board_code, null, "行业名没读到的没对上板块代码");
});

test("行业聚合:一只面积都没读到 → 面积是 null 不写 0;停牌不算平盘", async () => {
  const { groupAggregate } = await SCALE;
  const rows = groupAggregate([{ industry: "甲", board_code: null, stocks: [{ code: "1", name: "甲一", pct: null, area: null, suspended: true }] }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.area, null);
  assert.equal(rows[0]!.area_missing, 1);
  assert.equal(rows[0]!.suspended, 1);
  assert.equal(rows[0]!.flat, 0, "停牌不是平盘");
  assert.equal(rows[0]!.up, 0); assert.equal(rows[0]!.down, 0);
});

test("分组头读数:家数、涨 / 跌 / 平、停牌分开计,面积加权涨跌幅;面积没读到不计权重,一只都计不进是 null 不写 0", async () => {
  const { groupHeadline } = await SCALE;
  // 夹具「电子」:6 只(涨 3 · 跌 1 · 平 1 · 停牌 1),传音控股面积没读到 → 不计入加权
  const el = groupHeadline(FX.groups[1]!.stocks);
  assert.equal(el.count, 6);
  assert.equal(el.up, 3); assert.equal(el.down, 1); assert.equal(el.flat, 1); assert.equal(el.suspended, 1, "停牌单独计,不混进平盘");
  const expectW = (-1.4 * 580e9 + 3.2 * 310e9 + 6.8 * 92e9 + 0 * 74e9) / (580e9 + 310e9 + 92e9 + 74e9);
  assert.ok(Math.abs(el.wpct! - expectW) < 1e-9, `加权涨跌幅按面积算:${el.wpct} ≈ ${expectW}`);
  // 银行Ⅱ:三只都有面积,加权 = (0.4×21000 + 1.1×9100 − 0.6×2400) / 32500(亿)
  const bank = groupHeadline(FX.groups[0]!.stocks);
  assert.ok(Math.abs(bank.wpct! - (0.4 * 21000e8 + 1.1 * 9100e8 - 0.6 * 2400e8) / 32500e8) < 1e-9);
  // 停牌 / 无报价的即使有面积也不计权重
  const onlySusp = groupHeadline([{ code: "1", name: "甲", pct: 5, area: 1e12, suspended: true }]);
  assert.equal(onlySusp.suspended, 1); assert.equal(onlySusp.wpct, null, "停牌的不计进加权");
  // 涨跌幅全没读到:加权是 null,不写 0(0 是平盘,是另一个意思)
  const none = groupHeadline([
    { code: "1", name: "甲", pct: null, area: 1e12, suspended: false },
    { code: "2", name: "乙", pct: null, area: null, suspended: true },
  ]);
  assert.equal(none.wpct, null);
  // 空数组:全 0 + null,不炸
  const empty = groupHeadline([]);
  assert.equal(empty.count, 0); assert.equal(empty.wpct, null);
});

test("排行排序:涨跌幅 / 面积 / 名称;取不到的一律排最后(两个方向都是,不当 0 垫底);名称按中文拼音;不动原数组", async () => {
  const { rankRows } = await SCALE;
  const stocks = FX.groups[1]!.stocks; // 电子:6 只,卓胜微停牌(pct null)、传音控股面积没读到
  // 涨跌幅降序:韦尔 6.8 → 工富 3.2 → 传音 2.0 → 北方华创 0 → 中芯 -1.4 → 卓胜微(缺,最后)
  const byPct = rankRows(stocks, "pct", "desc").map((s) => s.name);
  assert.deepEqual(byPct, ["韦尔股份", "工业富联", "传音控股", "北方华创", "中芯国际", "卓胜微"]);
  // 升序:数值反过来,缺的仍在最后
  assert.deepEqual(rankRows(stocks, "pct", "asc").map((s) => s.name), ["中芯国际", "北方华创", "传音控股", "工业富联", "韦尔股份", "卓胜微"]);
  // 面积降序:中芯 5800 亿 → 工富 3100 → 韦尔 920 → 北方华创 740 → 卓胜微 220 → 传音(缺,最后)
  assert.deepEqual(rankRows(stocks, "area", "desc").map((s) => s.name), ["中芯国际", "工业富联", "韦尔股份", "北方华创", "卓胜微", "传音控股"]);
  // 名称:拼音序(北 < 传 < 工 < 韦 < 中 < 卓,localeCompare zh-CN)
  assert.deepEqual(rankRows(stocks, "name", "asc").map((s) => s.name), ["北方华创", "传音控股", "工业富联", "韦尔股份", "中芯国际", "卓胜微"]);
  assert.deepEqual(rankRows(stocks, "name", "desc").map((s) => s.name), ["卓胜微", "中芯国际", "韦尔股份", "工业富联", "传音控股", "北方华创"]);
  // 不动原数组(纯函数)
  assert.deepEqual(stocks.map((s) => s.name), ["中芯国际", "工业富联", "韦尔股份", "北方华创", "卓胜微", "传音控股"]);
});

test("微小矩形过滤:按面积占比数出画得出来 / 被隐藏 / 面积没读到;echarts 的 visibleMin 是平方像素,两边分开记", async () => {
  const { TREEMAP_VISIBLE_MIN_PX, VISIBLE_MIN_SHARE, marketVisibleMin, visibleMinFilter } = await SCALE;
  assert.equal(VISIBLE_MIN_SHARE, 0.0002);
  assert.equal(TREEMAP_VISIBLE_MIN_PX, 2, "visibleMin 的单位是 px²,不是占比");
  const stocks = [
    { code: "a", name: "甲", pct: 1, area: 1e12, suspended: false },
    { code: "b", name: "乙", pct: 1, area: 2e8, suspended: false },
    { code: "c", name: "丙", pct: 1, area: 5e7, suspended: false },
    { code: "d", name: "丁", pct: null, area: null, suspended: true },
  ];
  const v = visibleMinFilter(stocks);
  assert.equal(v.total, 1000250000000);
  assert.equal(v.kept, 1, "只有最大的那只过得了 0.02% 的门槛");
  assert.equal(v.hidden, 2);
  assert.equal(v.missing, 1, "面积没读到的画不出来,记「缺」");
  assert.equal(visibleMinFilter(stocks, 0.0001).kept, 2, "阈值放宽一档,第二只也画得出来");
  // 夹具:10 只里 9 只画得出来,1 只面积没读到
  const m = marketVisibleMin(FX.groups);
  assert.equal(m.kept, 9); assert.equal(m.hidden, 0); assert.equal(m.missing, 1);
  // 一只面积都没读到:合计是 null,不写 0
  const none = visibleMinFilter([{ code: "x", name: "戊", pct: null, area: null, suspended: true }]);
  assert.equal(none.total, null); assert.equal(none.kept, 0); assert.equal(none.missing, 1);
});
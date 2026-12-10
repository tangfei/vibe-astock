// 板块热度分页:用夹具渲染 SectorHeatView,断言用户看得到什么 —— 榜、缺的维度、题材单列、缺口写原因不写 0。
// 字段照 web/src/verticals/finance/shortline/viewTypes.ts(与后端 sector_heat.ts 同构)。
import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const DIR = "/src/verticals/finance/shortline";

const R = {
  date: "2026-10-10",
  available: true,
  reason: null,
  theme_count: 3,
  concentration: 0.58,
  rows: [
    { sector: "半导体", limit_up: 7, highest: 4, broken: 2, broken_rate: 0.22, first_seal: "093512",
      board_code: "BK1036", change_pct: 3.2, up_count: 180, down_count: 40, main_net: 1_200_000_000, main_pct: 2.1,
      heat: 90, used: ["limit_up", "board_change", "main_net", "seal"], missing: [], row_note: "" },
    { sector: "证券", limit_up: 3, highest: 3, broken: 1, broken_rate: 0.25, first_seal: "100203",
      board_code: "BK0473", change_pct: 1.8, up_count: 90, down_count: 30, main_net: -200_000_000, main_pct: -0.4,
      heat: 55, used: ["limit_up", "board_change", "main_net", "seal"], missing: [], row_note: "" },
    { sector: "银行", limit_up: null, highest: null, broken: null, broken_rate: null, first_seal: null,
      board_code: "BK0475", change_pct: 1.2, up_count: 30, down_count: 10, main_net: 800_000_000, main_pct: 1.0,
      heat: 41.7, used: ["board_change", "main_net"], missing: ["limit_up", "seal"], row_note: "缺 涨停只数、封板质量(按其余维度归一)" },
  ],
  rotation: { available: true, reason: null, dates: ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"],
    latest_date: "2026-10-09",
    topics: [{ tag: "固态电池", status: "连续 4 天", active_days: 4, top3_days: 4, latest: 4 },
      { tag: "AI漫剧", status: "隔 1 天回流", active_days: 2, top3_days: 1, latest: 3 }] },
  weights: { limit_up: 0.3, board_change: 0.25, main_net: 0.25, seal: 0.2 },
  summary: "2026-10-10:热度榜 3 个行业。热度前三:半导体 90、证券 55、银行 41.7。",
  note: "热度 = 涨停只数、行业涨跌、主力净流入、封板质量 = 1 − 炸板率四维名次加权分,乘 100;缺维度按其余权重归一。",
  timeliness: "行业对比与资金流今日榜是实时快照:行业对比为 Level-1 行情快照,资金流分钟级延迟;历史日期只按涨停结构算。",
  generated_at: "2026-10-10T08:00:00.000Z",
  gaps: ["资金流今日榜没取全:上游共 86 个板块,应取 50 个,分页中途断了,只拿到 30"],
  source: "东财涨停池 · 行业板块对比 · 板块资金流 · 题材轮动",
};

test("板块热度:榜上写全四个维度的读数;缺的维度标「缺」按其余归一;题材单列;缺口写原因", async () => {
  await withRenderer(async (r) => {
    const { SectorHeatView, sectorHeatSummary } = await r.load(`${DIR}/SectorHeatTab.tsx`);
    const t = textOf(r.html(SectorHeatView, { r: R }));

    // 横幅:摘要 + 口径 + 时效
    assert.match(t, /热度榜 3 个行业。热度前三:半导体 90、证券 55、银行 41\.7/);
    assert.match(t, /分钟级延迟/, "资金流时效声明要看得见");

    // 榜:表头与每一行(名次、行业、热度、涨停、最高板、炸板率、首封、行业涨跌、涨:跌、主力净额)
    assert.match(t, /行业热度榜/);
    assert.match(t, /涨停 最高板 炸板率 首封 行业涨跌 涨:跌 主力净额/);
    assert.match(t, /半导体 90\.0 7 4 22% 09:35 \+3\.20% 180:40 12 亿/);
    assert.match(t, /证券 55\.0 3 3 25% 10:02 \+1\.80% 90:30 -2 亿/);
    // 银行没涨停:涨停 / 最高板 / 炸板率 / 首封画「—」,行内标「缺」,热度照算(41.7)
    assert.match(t, /银行 缺 41\.7 — — — — \+1\.20% 30:10 8 亿/);

    // 主线题材单列(标签口径,不并进行业表)
    assert.match(t, /主线题材\(近 5 个交易日\)/);
    assert.match(t, /固态电池 连续 4 天 连续 4 天 · 进前三 4 天 · 最新一天 4 只/);
    assert.match(t, /AI漫剧 隔 1 天回流 连续 2 天 · 进前三 1 天 · 最新一天 3 只/);

    // 缺口与来源
    assert.match(t, /资金流今日榜没取全:上游共 86 个板块,应取 50 个,分页中途断了,只拿到 30/);
    assert.match(t, /来源:东财涨停池 · 行业板块对比 · 板块资金流 · 题材轮动/);

    // AI 页面上下文:榜、口径、时效、题材、缺口都给全
    const s = sectorHeatSummary(R);
    assert.match(s, /热度榜\(前十\):1\.半导体 热度 90\(涨停 7 只、最高板 4、炸板率 22%、行业 \+3\.20%、主力净额 12 亿\)/);
    assert.match(s, /3\.银行 热度 41\.7\(涨停 — 只、最高板 —、炸板率 —、行业 \+1\.20%、主力净额 8 亿,缺 涨停只数、封板质量/);
    assert.match(s, /主线题材:固态电池 连续 4 天\(进前三 4 天\);AI漫剧 隔 1 天回流\(进前三 1 天\)/);
    assert.match(s, /时效:.*分钟级延迟/);
    assert.match(s, /缺口:资金流今日榜没取全/);
  });
});

test("板块热度:超过 20 个行业只画前 20,写明总数;整榜没算出来时写原因,题材照常列", async () => {
  await withRenderer(async (r) => {
    const { SectorHeatView, sectorHeatSummary } = await r.load(`${DIR}/SectorHeatTab.tsx`);
    const many = { ...R, rows: Array.from({ length: 21 }, (_, i) => ({ ...R.rows[0], sector: `行业${i}` })) };
    const t = textOf(r.html(SectorHeatView, { r: many }));
    assert.match(t, /共 21 个行业,列热度前 20;完整榜在接口结果里/);
    assert.equal((t.match(/行业涨跌/g) ?? []).length >= 1, true);
    assert.doesNotMatch(t, /行业20/, "第 21 名不画");

    const off = { ...R, available: false, reason: "涨停结构与行业实时榜都没取到(3 项缺口)", rows: [] };
    const t2 = textOf(r.html(SectorHeatView, { r: off }));
    assert.match(t2, /这一项没算出来:涨停结构与行业实时榜都没取到\(3 项缺口\)/);
    assert.doesNotMatch(t2, /主力净额/, "榜没画出来时表头也不出现");
    assert.match(t2, /固态电池/, "题材轮动是另一条源,好的照常列");
    const s2 = sectorHeatSummary(off);
    assert.match(s2, /整榜没算出来:涨停结构与行业实时榜都没取到\(3 项缺口\)/);
  });
});
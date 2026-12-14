// 市场云图:画布之外必须永远留一份行业文字榜(手机和降级都靠它读数)。
// 断言打在展示层(可见文字、口径、时效、缺口、容器高度)和 buildTreemapOption 构建出来的结构上 ——
// SSR 只出首屏、canvas 在 Node 里画不出像素,所以**不断言画布像素**。
// 夹具见 test/fixtures/market-treemap.json(形状照后端 TreemapResult)。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import type { ChartPalette } from "../src/verticals/finance/lib/backtestView.ts";
import type { TreemapMetric, TreemapResult } from "../src/verticals/finance/shortline/viewTypes.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const DIR = "/src/verticals/finance/shortline";
const noop = () => {};
const FX = JSON.parse(readFileSync(new URL("./fixtures/market-treemap.json", import.meta.url), "utf8")) as TreemapResult;
/** 令牌写成 hsl(),叶子颜色可预期;浏览器里读到的是同一套令牌的另一种写法 */
const P: ChartPalette = {
  text: "T", grid: "G", axis: "A", strong: "S", primary: "P", primarySoft: "PS", benchmark: "B",
  rise: "hsl(0, 84%, 60%)", fall: "hsl(142, 71%, 45%)", neutral: "hsl(28, 8%, 22%)", tooltipBg: "TB", tooltipText: "TT",
};
type Option = { animation: boolean; tooltip: { formatter: (x: { data?: Record<string, unknown> }) => string }; series: Record<string, any>[] };

test("云图这一段:快照时效、范围、涨跌家数、图例、画出来多少只、行业文字榜都在;停牌单独计不当 0", async () => {
  await withRenderer(async (r) => {
    const { MarketMapView } = await r.load(`${DIR}/MarketMapTab.tsx`);
    const html = r.html(MarketMapView, { r: FX, metric: "total_mv" as TreemapMetric, onRefresh: noop });
    const t = textOf(html);
    assert.match(t, /市场云图\(行业 × 个股\)/);
    assert.match(t, /口径/, "口径按钮在(点开看说明)");
    // 时效写在段头:北京时间时刻 · 已过几分钟 · 复用还是现取(云图是 60 秒缓存,不是 15 分钟快照)
    assert.match(t, /快照 北京时间 10:05 · 已过 3 分钟 · 复用 60 秒内缓存/);
    assert.match(t, /沪深京A股\(含北交所\)/, "范围写在段头");
    assert.match(t, /市场云图:10 只里涨 6 · 跌 2 · 平 1 · 停牌 \/ 无报价 1/);
    assert.match(t, /涨 6 · 跌 2 · 平 1 · 停牌 \/ 无报价 1 ?\(合计 10 只\)/);
    // 红涨绿跌(现有 token 类):涨的家数红、跌的家数绿
    assert.match(html, /text-danger">6</);
    assert.match(html, /text-success">2</);
    // 画布容器给足高度(SSR 里只出这一层,像素由 echarts 在浏览器画)
    assert.match(html, /height:460px/);
    // 图例与微小矩形的账:画出来几只、隐藏几只、面积没读到几只
    assert.match(t, /红涨绿跌 · 面积 = 总市值 · 行业口径:东财行业\(f100\) · 停牌灰显\(记「缺」,不当 0\) · 行业名没读到的 1 只归在「未分组」/);
    assert.match(t, /画出来 9 只 · 面积占比不到 0\.02% 的 0 只没画 · 面积没读到 1 只/);
    // 文字榜:窄屏和降级都靠它,家数 / 涨跌平 / 停牌 / 面积合计一列不缺
    assert.match(t, /行业聚合文字榜\(按总市值合计排;手机和降级时以这张表为准\)/);
    assert.match(t, /# 行业 家数 涨 跌 平 停牌 \/ 无报价 总市值合计/);
    assert.match(t, /1 银行Ⅱ BK0475 3 2 1 0 0 32,500 亿/);
    assert.match(t, /2 电子 BK1201 6 3 1 1 1 10,780 亿/, "停牌 / 无报价单独一列,不混进平盘");
    assert.match(t, /3 未分组 1 1 0 0 0 50 亿/);
    // 口径:按钮在首屏,正文点开才出(口径正文在 AI 上下文那一条里断言)
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /这个数怎么算的/);
    assert.match(t, /全市场一趟约 60 页\(东财串行锁,首趟约 1-2 分钟\),服务端 60 秒缓存/);
    assert.match(t, /⚠️ 行业名没读到 1 只,归在「未分组」里/);
    assert.match(t, /⚠️ 传音控股的总市值这一轮没读到:面积记「缺」,不当 0/);
    assert.match(t, /来源:东财全市场 clist\(f100 行业分组\)\+ 东财行业板块清单对名/);
    assert.match(t, /刷新/);
    assert.doesNotMatch(t, /这一项没算出来/);
  });
});

test("云图经腾讯 hy2 备源:图例行业口径照后端 industry_caliber 标;后端没给退回东财行业(f100)", async () => {
  await withRenderer(async (r) => {
    const { MarketMapView } = await r.load(`${DIR}/MarketMapTab.tsx`);
    // 备源那轮:后端给 industry_caliber = 腾讯二级行业(hy2) → 图例照实标,不拿 f100 冒充
    const viaTx = { ...FX, industry_caliber: "腾讯二级行业(hy2)" } as TreemapResult;
    const t = textOf(r.html(MarketMapView, { r: viaTx, metric: "total_mv" as TreemapMetric, onRefresh: noop }));
    assert.match(t, /行业口径:腾讯二级行业\(hy2\)/);
    assert.doesNotMatch(t, /行业口径:东财行业/, "备源那轮不把腾讯的组标成东财 f100");
    // 主路径(后端没给 industry_caliber)→ 退回东财行业(f100),主路径文案一字不变
    const main = textOf(r.html(MarketMapView, { r: FX, metric: "total_mv" as TreemapMetric, onRefresh: noop }));
    assert.match(main, /行业口径:东财行业\(f100\)/);
  });
});

test("云图四态:加载中写慢在哪、没取到给重试、静默重读失败留旧内容并标注、算不出来写原因(不画一张假表)", async () => {
  await withRenderer(async (r) => {
    const { MarketMapSection, TREEMAP_SLOW_HINT } = await r.load(`${DIR}/MarketMapTab.tsx`);
    assert.equal(TREEMAP_SLOW_HINT.includes("约 1-2 分钟"), true);
    const loading = textOf(r.html(MarketMapSection, { st: { state: "loading" }, onRefresh: noop }));
    assert.match(loading, /云图加载中…/);
    assert.match(loading, /首次全市场取数要跑一会儿\(约 1-2 分钟\),之后走缓存;页面切到后台就停/, "慢是慢在取数,别让人以为卡死");
    const failed = textOf(r.html(MarketMapSection, { st: { state: "failed", why: "东财 clist 502" }, onRefresh: noop }));
    assert.match(failed, /这次没取到:东财 clist 502。不代表没有,点刷新重试/);
    assert.match(failed, /重试/);
    // 静默重读失败:旧内容留着,照实说是上一次取到的
    const stale = textOf(r.html(MarketMapSection, {
      st: { state: "done", data: { ...FX, snapshot: { ...FX.snapshot, cached: false } }, stale: "clist 502" }, onRefresh: noop,
    }));
    assert.match(stale, /最近一次刷新没取到:clist 502。下面是上一次取到的内容/);
    assert.match(stale, /银行Ⅱ/, "旧内容留着");
    // 整榜没算出来:写原因,不画云图也不画一张假装是读数的表
    const off = textOf(r.html(MarketMapSection, {
      st: { state: "done", data: { ...FX, available: false, reason: "全市场 clist 打不开(缺口 2 项)" } }, onRefresh: noop,
    }));
    assert.match(off, /这一项没算出来:全市场 clist 打不开\(缺口 2 项\)。缺口和来源写在下面,不当成 0 只/);
    assert.doesNotMatch(off, /行业聚合文字榜/, "没算出来就不画表");
    assert.match(off, /⚠️ 行业名没读到 1 只/, "缺口照旧给");
    // 有内容但一个分组都没读到:同样不画
    const empty = textOf(r.html(MarketMapSection, { st: { state: "done", data: { ...FX, groups: [] } }, onRefresh: noop }));
    assert.match(empty, /一个行业分组都没读到:云图不画/);
    assert.doesNotMatch(empty, /行业聚合文字榜/);
  });
});

test("云图配置:treemap series、面包屑、下钻、窄屏关缩放关分组标题;叶子颜色红涨绿跌、停牌中性灰、面积没读到记 0", async () => {
  await withRenderer(async (r) => {
    const { MarketTreemap, buildTreemapOption } = await r.load(`${DIR}/MarketTreemap.tsx`);
    // 没有分组就不画(文字榜兜底),不是画一张空图
    assert.equal(buildTreemapOption({ ...FX, groups: [] }, P, "total_mv", false), null);
    assert.equal(r.html(MarketTreemap, { r: { ...FX, groups: [] } as TreemapResult, metric: "total_mv" as TreemapMetric }), "");

    const o = buildTreemapOption(FX, P, "total_mv", false) as Option;
    assert.equal(o.animation, false, "五千多个矩形每 15 秒整份重建,动画只拖帧");
    assert.equal(o.series.length, 1);
    const s = o.series[0]!;
    assert.equal(s.type, "treemap");
    assert.equal(s.roam, true, "宽屏开着缩放");
    assert.equal(s.nodeClick, "zoomToNode", "点行业下钻");
    assert.equal(s.visibleMin, 2, "echarts 的 visibleMin 单位是平方像素");
    assert.equal(s.breadcrumb.show, true, "面包屑是 treemap series 自己的选项,不用另注册组件");
    assert.equal(s.upperLabel.show, true);
    assert.equal(s.label.show, true);
    assert.equal(o.tooltip.confine, true);

    // 窄屏:375px 上标签必糊 → 关缩放、关分组标题,面包屑和文字榜兜底
    const nm = buildTreemapOption(FX, P, "total_mv", true) as Option;
    assert.equal(nm.series[0]!.roam, false);
    assert.equal(nm.series[0]!.upperLabel.show, false);
    assert.equal(nm.series[0]!.label.show, false);
    assert.equal(nm.series[0]!.breadcrumb.show, true);

    // 分组 = 行业,叶子 = 个股
    assert.equal(s.data.length, 3);
    const bank = s.data[0]!;
    assert.equal(bank.name, "银行Ⅱ");
    assert.equal(bank.board_code, "BK0475");
    assert.equal(bank.children.length, 3);
    const color = (gi: number, li: number) => s.data[gi]!.children[li]!.itemStyle.color;
    // 2026-12-14 用户反馈太浅(参考云图小幅度也是饱和的红/绿):地板 0.3→0.55 + 开方曲线,小幅度快速上色
    assert.equal(color(0, 0), "hsla(0, 84%, 60%, 0.658)", "工商银行 +0.4% → 涨红,高饱和地板档");
    assert.equal(color(0, 1), "hsla(0, 84%, 60%, 0.728)", "招商银行 +1.1% → 更实的红");
    assert.equal(color(0, 2), "hsla(142, 71%, 45%, 0.682)", "平安银行 -0.6% → 跌绿");
    assert.equal(color(1, 3), "hsla(28, 8%, 22%, 0.180)", "恰好平盘 → 中性淡档,不是红也不是绿");
    assert.equal(color(1, 4), "hsl(28, 8%, 22%)", "停牌 / 无报价 → 中性灰原色,记「缺」不当 0");
    assert.equal(color(1, 2), "hsla(0, 84%, 60%, 0.994)", "韦尔股份 +6.8% → 很接近顶格(±7% 才顶格)");
    // 面积没读到的叶子按 0 布局(echarts 认面积),但另记一个标 —— tooltip 写「没读到」,不写「0 亿」
    assert.equal(s.data[1]!.children[5]!.value, 0);
    assert.equal(s.data[1]!.children[5]!.area_missing, true, "面积没读到要标出来,不当成 0 亿");
    assert.equal(s.data[1]!.children[4]!.area_missing, false);
    assert.equal(s.data[1]!.children[5]!.name, "传音控股");
    assert.equal(s.data[2]!.board_code, null, "行业名没读到的没对上板块代码");

    // tooltip:叶子给代码 / 行业 / 涨跌幅 / 面积;分组给只数与涨跌构成(一组没有一个涨跌幅)
    const fmt = o.tooltip.formatter;
    const leaf = fmt({ data: s.data[0]!.children[0] });
    assert.match(leaf, /<b>工商银行<\/b> <span style="opacity:\.7">601398<\/span> · 银行Ⅱ/);
    assert.match(leaf, /涨跌幅:\+0\.40%/);
    assert.match(leaf, /总市值:21,000 亿/);
    const susp = fmt({ data: s.data[1]!.children[4] });
    assert.match(susp, /涨跌幅:停牌 \/ 无报价\(记「缺」,不当 0\)/);
    assert.match(susp, /总市值:220 亿/);
    const noArea = fmt({ data: s.data[1]!.children[5] });
    assert.match(noArea, /总市值:没读到/, "面积没读到写明,不写 0 亿");
    const grp = fmt({ data: bank });
    assert.match(grp, /<b>银行Ⅱ<\/b> · 3 只\(涨 2 · 跌 1 · 平 0 · 停牌 \/ 无报价 0\)/);
    assert.doesNotMatch(grp, /涨跌幅:/, "分组头不给一个假的涨跌幅");
    // 分组头 tooltip 追加面积加权涨跌幅(整组偏强偏弱,不是某只的价):银行Ⅱ = (0.4×21000 + 1.1×9100 − 0.6×2400) / 32500 ≈ +0.52%
    assert.match(grp, / · 加权 \+0\.52%/);
    // 分组头标签:行业名 + 涨 / 跌只数(rich 分段,红涨绿跌同叶子配色;2026-12-12 Simon:云图要看得见涨跌家数)
    assert.match(s.upperLabel.formatter({ data: bank }), /\{name\|银行Ⅱ\} \{up\|涨 2\} \{down\|跌 1\}/);
    assert.match(s.upperLabel.formatter({ data: s.data[1] }), /\{name\|电子\} \{up\|涨 3\} \{down\|跌 1\}/);
    assert.ok(s.upperLabel.rich.up && s.upperLabel.rich.down, "涨跌各一段色,取自令牌(rise / fall)");
    // 叶子标签直接写「名称 + 涨跌幅」(2026-12-14 用户要求:不用悬停才看得到);停牌 / 分组自身没有 pct → 只写名字
    assert.equal(s.label.formatter({ data: s.data[0]!.children[0] }), "工商银行 +0.40%");
    assert.equal(s.label.formatter({ data: s.data[1]!.children[3] }), "北方华创 0.00%", "平盘写 0.00%,不带正号");
    assert.equal(s.label.formatter({ data: s.data[1]!.children[4] }), "卓胜微", "停牌 / 无报价:只写名字,不编一个 pct");
    assert.equal(s.label.formatter({ data: bank }), "银行Ⅱ", "分组节点自身没有 pct,只写名字");
    assert.equal(s.label.overflow, "truncate", "块太小装不下就截断");
    assert.equal(s.labelLayout.hideOverlap, true, "标签重叠就隐藏,五千多个小方块别糊成一片");
    // 换成成交额口径,tooltip 里的口径名跟着换
    const amt = buildTreemapOption(FX, P, "amount", false) as Option;
    assert.match(amt.tooltip.formatter({ data: amt.series[0]!.data[0]!.children[0] }), /成交额:21,000 亿/);
    // 后端给的名字拼进 tooltip 前转义(别让它带标签进来)
    const weird = buildTreemapOption({ ...FX, groups: [{ industry: "<b>怪</b>", board_code: null, stocks: [{ code: "1", name: "甲<b>", pct: 1, area: 1e10, suspended: false }] }] } as TreemapResult, P, "total_mv", false) as Option;
    const w = weird.tooltip.formatter({ data: weird.series[0]!.data[0] });
    assert.match(w, /&lt;b&gt;怪&lt;\/b&gt;/);
    assert.doesNotMatch(w, /<b>怪/, "分组名里的标签被转义");
  });
});

test("云图全屏:盒包住整段(全屏里切口径不掉出全屏),画布高度换撑满视口的公式;内联档仍是 460px、盒子不带遮罩类", async () => {
  await withRenderer(async (r) => {
    const { MarketMapView, FS_CHART_HEIGHT } = await r.load(`${DIR}/MarketMapTab.tsx`);
    assert.equal(FS_CHART_HEIGHT, "max(300px, calc(100dvh - 250px))", "全屏画布高度:视口高扣切换条与段头,小屏保底 300px");
    // 全屏档:画布容器高度换成 CSS 长度串(EChart 的 ResizeObserver 跟着容器改尺寸,canvas 重排)
    const fsHtml = r.html(MarketMapView, { r: FX, metric: "amount" as TreemapMetric, onRefresh: noop, fullscreen: true });
    assert.match(fsHtml, /height:max\(300px, calc\(100dvh - 250px\)\)/);
    assert.match(fsHtml, /成交额/, "全屏里图例照标当前口径");
    // 内联档:高度不变,盒子也不带全屏 / 遮罩类(没按下面就该是普通一段)
    const inlineHtml = r.html(MarketMapView, { r: FX, metric: "amount" as TreemapMetric, onRefresh: noop });
    assert.match(inlineHtml, /height:460px/);
    assert.doesNotMatch(inlineHtml, /fixed inset-0/);
  });
});

test("AI 上下文:云图给口径、时效、范围、涨跌家数、面积居前的行业、未分组只数与缺口;整榜没算出来写原因", async () => {
  await withRenderer(async (r) => {
    const { treemapSummary } = await r.load(`${DIR}/MarketMapTab.tsx`);
    assert.equal(treemapSummary(null), null, "没给数据就不登记这一段");
    const s = treemapSummary(FX)!;
    assert.match(s, /市场云图\(快照 北京时间 10:05 · 已过 3 分钟 · 复用 60 秒内缓存\):范围 沪深京A股\(含北交所\),面积 = 总市值/);
    assert.match(s, /涨跌家数:涨 6 · 跌 2 · 平 1 · 停牌 \/ 无报价 1\(合计 10 只\)/);
    assert.match(s, /面积居前的行业\(前 8\):1\.银行Ⅱ 3 只\(涨 2 · 跌 1 · 平 0 · 停牌 0\) · 32,500 亿;2\.电子 6 只\(涨 3 · 跌 1 · 平 1 · 停牌 1\) · 10,780 亿;3\.未分组 1 只\(涨 1 · 跌 0 · 平 0 · 停牌 0\) · 50 亿/);
    assert.match(s, /行业名没读到的 1 只,归在「未分组」里\(缺口写在下面,不静默丢\)/);
    assert.match(s, /口径:面积 = 总市值\(f20\)/);
    assert.match(s, /时效:全市场一趟约 60 页/);
    assert.match(s, /缺口:行业名没读到 1 只,归在「未分组」里;传音控股的总市值这一轮没读到:面积记「缺」,不当 0/, "缺口给全,不让 AI 当全量");
    assert.doesNotMatch(s, /平安银行|浮动盈亏|持仓|自选/, "全市场读数不夹带持仓与自选");
    const amt = treemapSummary({ ...FX, metric: "amount" })!;
    assert.match(amt, /面积 = 成交额/);
    const off = treemapSummary({ ...FX, available: false, reason: "全市场 clist 打不开" })!;
    assert.match(off, /整榜没算出来:全市场 clist 打不开/);
    // 家数没读到:写「—」,不写 0
    const none = treemapSummary({ ...FX, totals: { up: 0, down: 0, flat: 0, suspended: 0, count: 0 } })!;
    assert.match(none, /合计 0 只/);
    const missing = treemapSummary({ ...FX, totals: undefined })!;
    assert.match(missing, /涨 — · 跌 — · 平 — · 停牌 \/ 无报价 —\(合计 — 只\)/, "家数没读到写「—」不写 0");
  });
});

test("悬停排行面板:组头给家数 / 涨跌平 / 停牌与面积加权涨跌幅;排序按钮在;行给涨跌幅与面积,停牌 / 没读到记「缺」不当 0", async () => {
  await withRenderer(async (r) => {
    const { GroupRankPanel } = await r.load(`${DIR}/GroupRankPanel.tsx`);
    const stocks = FX.groups[1]!.stocks; // 电子 6 只:涨 3 · 跌 1 · 平 1 · 停牌 1;传音面积没读到
    const html = r.html(GroupRankPanel, { industry: "电子", stocks, areaLabel: "总市值" });
    const t = textOf(html);
    assert.match(html, /aria-label="行业个股排行 · 电子"/);
    assert.match(t, /电子/);
    assert.match(t, /6 只 · 涨 3 · 跌 1 · 平 1 · 停牌 \/ 无报价 1/);
    // 面积加权:(-1.4×5800 + 3.2×3100 + 6.8×920 + 0×740) / (5800+3100+920+740) ≈ +0.76%
    assert.match(t, /面积加权涨跌幅: \+0\.76%/);
    // 排序按钮:三个都在,默认涨跌幅选中(降序)
    assert.match(html, /aria-label="排行排序"/);
    assert.match(t, /涨跌幅 ↓/);
    assert.match(t, /面积/);
    assert.match(t, /名称/);
    // 默认按涨跌幅降序:韦尔 → 工富 → 传音 → 北方华创 → 中芯 → 卓胜微(停牌记「缺」排最后)
    assert.match(t, /韦尔股份[\s\S]*工业富联[\s\S]*传音控股[\s\S]*北方华创[\s\S]*中芯国际[\s\S]*卓胜微/);
    assert.match(t, /\+6\.80%/);
    assert.match(t, /-1\.40%/);
    // 停牌记「缺」不当 0;传音面积没读到也记「缺」
    assert.match(t, /卓胜微 300782 缺/, "停牌记「缺」,不当 0");
    assert.match(t, /传音控股 688036 \+2\.00% 缺/, "面积没读到的记「缺」,不写 0 亿");
    // 一只都没读到:写明白,不画空榜
    const empty = textOf(r.html(GroupRankPanel, { industry: "空组", stocks: [], areaLabel: "总市值" }));
    assert.match(empty, /这个分组一只都没读到/);
    assert.match(empty, /面积加权涨跌幅:没读到\(不当 0\)/);
  });
});

test("云图这一段把悬停排行写进段头提示,画布包在 relative 盒里(面板浮在画布右上角)", async () => {
  await withRenderer(async (r) => {
    const { MarketMapView } = await r.load(`${DIR}/MarketMapTab.tsx`);
    const html = r.html(MarketMapView, { r: FX, metric: "total_mv" as TreemapMetric, onRefresh: noop });
    assert.match(textOf(html), /悬停行业格浮出该行业个股排行/);
    assert.match(html, /class="relative"/, "面板的浮出层要有定位盒");
  });
});

test("云图分页首屏:面积口径切换条(总市值 / 成交额)与「首趟慢在取数」的提示都在", async () => {
  await withRenderer(async (r) => {
    const { MarketMapTab } = await r.load(`${DIR}/MarketMapTab.tsx`);
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const Page = () => createElement(AiPageProvider, null, createElement(MarketMapTab, {}));
    const html = r.html(Page, {});
    const t = textOf(html);
    assert.match(html, /role="group" aria-label="云图面积口径"/);
    assert.match(t, /总市值 成交额/);
    assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1, "默认只有总市值那一项是选中的");
    assert.match(html, /aria-pressed="false"/, "成交额那一项没被选中");
    assert.match(t, /面积口径切换会重取一次\(服务端 60 秒缓存兜底\)/);
    // 全屏按钮(2026-12-12 Simon:云图要能点全屏,两个口径都在全屏里看):常驻切换条、默认没按下;
    // 全屏盒的 fixed 类只在按下后才挂,SSR 首帧断言不到点开那一帧,这里钉按钮本体和形状
    assert.match(t, /全屏/);
    assert.match(html, /aria-pressed="false" class="inline-flex items-center gap-1[^"]*">[\s\S]*?全屏<\/button>/, "全屏按钮用 BTN_MINI 的段头小按钮形状");
    // 首屏还在取:写加载中,并把「慢在取数不在画」说清楚(页面切到后台就停)
    assert.match(t, /市场云图加载中…/);
    assert.match(t, /首次全市场取数要跑一会儿\(约 1-2 分钟\),之后走缓存;页面切到后台就停,切回来接着取/);
  });
});
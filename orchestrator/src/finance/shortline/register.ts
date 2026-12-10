/**
 * 短线(Vibe AStock)的界面视图登记。和 VR 原有的视图分开放,VR 合并上游时这边不打架。
 * 由 `../register_tasks.ts` 导入一次(提供 API 的入口才需要视图)。
 */
import { registerView } from "../../views.ts";
import { boardFlow } from "./board_flow.ts";
import { shortlineHistory } from "./history.ts";
import { shortlineIntraday, shortlineIntradayAct } from "./intraday.ts";
import { marketTreemap } from "./market_treemap.ts";
import { shortlineReview, shortlineReviewAct } from "./review.ts";
import { shortlineSamples } from "./samples.ts";
import { sectorHeat } from "./sector_heat.ts";
import { stockFlow } from "./stock_flow.ts";
import { shortlineStructure } from "./structure.ts";
import { shortlineVerify, shortlineVerifyAct } from "./verification.ts";
import { shortlineWatchAct, shortlineWatchAlerts } from "./watch.ts";
import { shortlineWeekly } from "./weekly.ts";
import { shortlineWeeklyReview, shortlineWeeklyReviewAct } from "./weekly_review.ts";

registerView({ id: "shortline_history", label: "情绪历史", run: shortlineHistory });
registerView({ id: "shortline_verify", label: "明日验证", run: shortlineVerify, act: shortlineVerifyAct });
registerView({ id: "shortline_samples", label: "涨停样本统计", run: shortlineSamples });
registerView({ id: "shortline_structure", label: "结构变化", run: shortlineStructure });
registerView({ id: "shortline_sector_heat", label: "板块热度", run: sectorHeat });
registerView({ id: "shortline_board_flow", label: "行业资金流", run: boardFlow });
registerView({ id: "shortline_stock_flow", label: "个股资金流", run: stockFlow });
registerView({ id: "market_treemap", label: "市场云图", run: marketTreemap });
registerView({ id: "shortline_review", label: "AI 复盘", run: shortlineReview, act: shortlineReviewAct });
registerView({ id: "shortline_weekly", label: "近 5 天热度与龙头谱系", run: shortlineWeekly });
registerView({ id: "shortline_weekly_review", label: "AI 周报", run: shortlineWeeklyReview, act: shortlineWeeklyReviewAct });
registerView({ id: "shortline_intraday", label: "竞价与盘中路径", run: shortlineIntraday, act: (ctx, body, signal) => shortlineIntradayAct(ctx, body, signal) });
registerView({ id: "shortline_watch", label: "盯盘 · 实时动态", run: shortlineWatchAlerts, act: (ctx, body, signal) => shortlineWatchAct(ctx, body, signal) });

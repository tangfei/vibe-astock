/**
 * 量化研究 MVP 的界面查询。由 `../page_queries.ts` 合进 FINANCE_PAGE_QUERIES。
 * 页面只说「要哪一屏」,端点名、参数、营业日注入都声明在这里。
 */
import type { PageQueryDef } from "../../plugin.ts";

/** 只许改日期,别的口径不开放(与 shortline/pages.ts 的 DATE_ONLY 同口径;那份没导出、也不在本次改动范围,抄一行) */
const DATE_ONLY = ["date"] as const;

export const QUANT_PAGE_QUERIES: Record<string, PageQueryDef> = {
  quant: {
    title: "量化研究 · 拥挤与趋同",
    intent: "市场结构集中度:这段行情是普涨还是窄幅抱团,成交集中度在最近历史里处什么分位",
    blocks: [
      {
        id: "crowding", title: "拥挤与趋同",
        note: "全市场成交额集中度(前 1% / 5% / 10% 只数占比、HHI、有效只数、基尼)+ 涨跌宽度与龙头领先度;通达信盘后包单日单源,口径不与东财 / 新浪混比",
        endpoint: "quant_market_crowding", userArgs: DATE_ONLY,
      },
    ],
  },
  quant_flows: {
    title: "量化研究 · 资金与杠杆动向",
    intent: "杠杆资金与份额的变动:两融余额和融资净买入、全市场龙虎榜净买、沪深 ETF 份额变化",
    // 龙虎榜要营业日(trade_date):由后端按交易日历解析注入,不按本地时间猜
    needsContext: true,
    blocks: [
      { id: "margin", title: "两融余额", note: "全市场融资融券余额与融资净买入;T 日数据 T+1 发布,最新一条通常是上一个交易日", endpoint: "em_market_margin", args: { days: 250 } },
      // ⚠️ 这个端点的参数叫 trade_date,不是 date —— 注入前先改名(同 review 页 dragon 块)
      { id: "lhb", title: "龙虎榜", note: "按净买额排;同一只标的可能因多条上榜理由重复出现", endpoint: "em_daily_dragon_tiger", injectContext: true, injectAs: { date: "trade_date" } },
      { id: "etf_sh", title: "沪市 ETF 份额", note: "上交所按日归档(万份);缺省给上一个交易日", endpoint: "etf_shares", args: { exchange: "SH" } },
      { id: "etf_sz", title: "深市 ETF 快照", note: "深交所只给当日快照;T 日晚为预估、T+1 早为确认值", endpoint: "etf_shares", args: { exchange: "SZ" } },
    ],
  },
};
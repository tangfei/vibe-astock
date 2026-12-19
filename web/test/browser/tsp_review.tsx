// 仅用于浏览器回归:真实页面和组件 + 合成数据,不访问个人 API 或模型。
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useNavigate } from "react-router-dom";
import { AiPageProvider, useCurrentAiPage } from "../../src/core/ai/pageContext";
import { Watch } from "../../src/verticals/finance/pages/Watch";
import { DataStatusPanel } from "../../src/verticals/finance/components/DataStatusPanel";
import { backend } from "../../src/verticals/finance/lib/backend";
import type { StockDossierResult } from "../../src/verticals/finance/lib/stockDossier";
import flow from "../fixtures/stock-flow.json";
import "../../src/index.css";

const pending = new Map<string, (r: StockDossierResult) => void>();
backend.shortlineWatchPoll = async () => { throw new Error("合成夹具不提供个人盯盘数据"); };
backend.shortlineIntraday = async () => { throw new Error("合成夹具不提供竞价数据"); };
backend.shortlineView = async (id) => {
  if (id === "shortline_stock_flow") return flow as never;
  throw new Error("浏览器测试未提供此视图");
};
backend.stockDossier = ({ symbol }) => new Promise((resolve) => { pending.set(symbol, resolve); });
function resolve(code: string) {
  const symbol = code.split(".")[0]!;
  pending.get(code)?.({ symbol, name: `公开样本${symbol}`, industry: `公开样本${symbol}`, list_date: null,
    total_shares: null, float_shares: null, market_cap: null, float_market_cap: null,
    concepts: [], business: [], business_periods: [], holders: { period: null, rows: [] },
    free_holders: { period: null, rows: [] }, fetched_at: null, cached: false,
    generated_at: "2026-12-19T00:00:00Z", gaps: [], sources: ["合成测试夹具"] });
}
function Context() {
  const page = useCurrentAiPage();
  return <output data-testid="ai-context">{page?.context ?? "空上下文"}</output>;
}
function App() {
  const navigate = useNavigate();
  const [loggedIn, setLoggedIn] = useState(true);
  const [status, setStatus] = useState(false);
  return <>
    <nav style={{ position: "relative", zIndex: 100 }}>
      <button onClick={() => navigate("/watch/flow")}>打开资金流</button>
      <button onClick={() => navigate("/watch/intraday")}>外部切换分页</button>
      <button onClick={() => resolve("600519")}>返回A结果</button>
      <button onClick={() => resolve("300750")}>返回B结果</button>
      <button onClick={() => setLoggedIn((v) => !v)}>切换测试登录态</button>
      <button onClick={() => setStatus((v) => !v)}>切换空报告</button>
      <button>外部AI入口</button>
    </nav>
    {status ? <DataStatusPanel view={{ checked_at: null, sample_note: "还没有健康报告", items: [], gaps: ["全部端点未验证"] }} />
      : loggedIn && <AiPageProvider><Watch /><Context /></AiPageProvider>}
  </>;
}
createRoot(document.getElementById("root")!).render(<BrowserRouter><App /></BrowserRouter>);

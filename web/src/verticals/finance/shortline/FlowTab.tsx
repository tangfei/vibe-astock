/**
 * 盯盘 · 资金流向:板块 / 个股 / 指数贡献三个子视图,共用一套时效与缺口叙事(不拆成三个一级分页,
 * 否则「快照时刻 · 已过几分钟 · 复用还是现取」要说三遍)。
 * 🔴 三路都是当下口径(useNowView,不发 date —— 这几个视图后端本就忽略 date,独立分页也没有轮询给的 date)。
 * 静默重读只打**正在看的那一路**,页面在后台就停(useQuietReload 的可见性门禁);指数贡献按需取,不轮询:
 * 成分多的指数一轮要几十次行情调用,没人看着也打上游说不过去。
 * 板块那一路整段搬自实时动态(BoardFlowSection),不是复制 —— 实时动态那边已经不取了。
 * 只列客观读数:描述已发生的资金流,不是预测、不是推荐。
 */
import { useState } from "react";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { useQuietReload } from "@/lib/quietReload";
import { useAiPage } from "../../../core/ai/pageContext";
import { BoardFlowSection, FLOW_RELOAD_MS, RefreshButton, boardFlowLine } from "./BoardFlowSection";
import { INDEX_PICKER_HINT, IndexContribView, IndexPicker, indexContribSummary } from "./IndexContribTab";
import { StockFlowSection, stockFlowLine } from "./StockFlowSection";
import { ViewSlot } from "./ViewBits";
import { useNowView } from "./useView";
import type { BoardFlowResult, IndexContribResult, StockFlowResult } from "./viewTypes";

type Sub = "board" | "stock" | "contrib";

const SUBS: { key: Sub; label: string }[] = [
  { key: "board", label: "板块" },
  { key: "stock", label: "个股" },
  { key: "contrib", label: "指数贡献" },
];
const SUB_LABEL: Record<Sub, string> = { board: "板块", stock: "个股", contrib: "指数贡献" };
const SUB_HINT: Record<Sub, string> = {
  board: "行业板块今日榜(东财行业口径);快照 15 分钟内复用,页面每 5 分钟静默重读一次,切到后台就停",
  stock: "个股主力净额榜(超大单 + 大单净流入);全市场口径,ETF 不在榜里;快照 5 分钟内复用",
  contrib: "把指数的涨跌拆到成分头上(贡献点 = 权重 × 当日涨跌幅);当下 / 收盘口径,不随复盘日期变",
};
/** 指数贡献取数慢在哪:成分多的指数要一批批取行情 */
const CONTRIB_SLOW_HINT = "成分多的指数要一批批取行情(上证综指 2000 多只成分 ≈ 45 批),约十几秒;权重文件按天缓存";

const SUGGESTIONS: Record<Sub, string[]> = {
  board: [
    "资金流流入居前的行业,和板块热度那边的涨停分布对得上吗",
    "流入前十里,主力净额和板块涨跌方向一致的有几只,说明了什么已发生的现象",
    "流出居前的行业是普跌,还是个别票拖累",
  ],
  stock: [
    "流入前十的票,净占比(主力净额 ÷ 成交额)高不高,说明这笔钱是主动还是被动",
    "流出前十里有没有和流入前十同行业的,同一行业两头都上榜说明什么",
    "主力净额榜和成交额榜的差别在哪(榜按主力净额排,不是按成交额)",
  ],
  contrib: [
    "今天指数的涨跌是权重股拉着的,还是普涨普跌?按失真和涨跌家数读",
    "贡献前五里,谁的贡献点和它的权重最不相称,说明了什么已发生的现象",
    "指数涨、等权平均跌(或反过来)这种组合,通常怎么读",
  ],
};

export function FlowTab({ onPickStock, contextPaused = false }: {
  /** 点个股榜的名称时交给页面开跨榜单速览抽屉(StockPeekDrawer);不给就不长入口 */ onPickStock?: (code: string) => void;
  /** 抽屉开着:这一段让出 AI 页面上下文(useAiPage 不登记也不清),交给抽屉登记的那份 */ contextPaused?: boolean;
} = {}) {
  const [sub, setSub] = useState<Sub>("board");
  const [boardNonce, setBoardNonce] = useState(0);
  const [stockNonce, setStockNonce] = useState(0);
  const [contribNonce, setContribNonce] = useState(0);
  const [index, setIndex] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [boardSt, boardReload] = useNowView<BoardFlowResult>("shortline_board_flow", undefined, boardNonce);
  const [stockSt, stockReload] = useNowView<StockFlowResult>("shortline_stock_flow", undefined, stockNonce);
  // 指数贡献按需取:段头刷新带 refresh=1 现取,不跟静默轮询(成分多的指数一轮几十次行情调用)
  const [contribSt] = useNowView<IndexContribResult>("index_contrib", { index }, contribNonce, setBusy);
  // 静默重读:只重读正在看的那一路(指数贡献按需,不跟着轮询)
  useQuietReload(() => {
    if (sub === "board") boardReload();
    else if (sub === "stock") stockReload();
  }, FLOW_RELOAD_MS);

  const board = boardSt.state === "done" ? boardSt.data : null;
  const stock = stockSt.state === "done" ? stockSt.data : null;
  const contrib = contribSt.state === "done" ? contribSt.data : null;
  // AI 上下文随子视图切:三个子视图各给各的事实(时效、口径、缺口都在行里),不让 AI 当全量
  const context = sub === "board" ? boardFlowLine(board) : sub === "stock" ? stockFlowLine(stock) : contrib ? indexContribSummary(contrib) : null;
  useAiPage(context ? {
    key: `watch:flow:${sub}${sub === "contrib" ? `:${index ?? contrib?.index.id ?? ""}` : ""}`,
    title: `盯盘 · 资金流向 · ${SUB_LABEL[sub]}`,
    context,
    suggestions: SUGGESTIONS[sub],
  } : null, !contextPaused);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedToggle<Sub> label="资金流向的子视图" value={sub} options={SUBS} onChange={setSub} />
        <span className="text-[11px] text-muted-foreground">{SUB_HINT[sub]}</span>
      </div>
      {sub === "board" && <BoardFlowSection st={boardSt} onRefresh={() => setBoardNonce((n) => n + 1)} />}
      {sub === "stock" && <StockFlowSection st={stockSt} onRefresh={() => setStockNonce((n) => n + 1)} onPick={onPickStock} />}
      {sub === "contrib" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <IndexPicker indexes={contrib?.indexes ?? []} value={index ?? contrib?.index.id} onChange={setIndex} disabled={busy} />
            <RefreshButton onRefresh={() => setContribNonce((n) => n + 1)} label={busy ? "取数中…" : "刷新"} disabled={busy} />
          </div>
          <p className="text-[11px] text-muted-foreground">{INDEX_PICKER_HINT}</p>
          <ViewSlot st={contribSt} label="指数贡献" slow={CONTRIB_SLOW_HINT}>{(d) => <IndexContribView r={d} />}</ViewSlot>
        </div>
      )}
    </div>
  );
}
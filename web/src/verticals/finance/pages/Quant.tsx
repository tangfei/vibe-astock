/**
 * 量化研究(2026-12-11 加,研究工具组):分页 —— 拥挤与趋同 / 资金与杠杆动向 / 因子检验 / 风格检测。
 * 分页由地址推导(/quant/:tab,tab ∈ crowding | flows | factors | style,不认识的回落 crowding),不占侧栏 ——
 * 和 /watch/:tab、/signals/:tab 同款;这页没有金额、持仓与个人数据,纯市场读数,
 * AI 上下文只放市场读数(结构读数 + 条件命中率方向读数;历史频率读数,不是买卖建议)。刷新按钮照 Signals 的 nonce 样板。
 */
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeftRight, ChartScatter, Flame, RefreshCw, Scale } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageTabs, type PageTab } from "@/components/ui/PageTabs";
import { cn } from "@/lib/utils";
import { CrowdingTab } from "@/quant/CrowdingTab";
import { FlowTab } from "@/quant/FlowTab";
import { FactorTab } from "@/quant/FactorTab";
import { StyleTab } from "@/quant/StyleTab";

type QuantTab = "crowding" | "flows" | "factors" | "style";
const TABS: PageTab<QuantTab>[] = [
  { key: "crowding", label: "拥挤与趋同", icon: Flame },
  { key: "flows", label: "资金与杠杆动向", icon: ArrowLeftRight },
  { key: "factors", label: "因子检验", icon: ChartScatter },
  { key: "style", label: "风格检测", icon: Scale },
];

const SUBTITLE: Record<QuantTab, string> = {
  crowding: "成交额集中度、拥挤分位与风格超额:结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);历史频率读数,不是买卖建议;单日单源通达信盘后包,缺口写明原因",
  flows: "两融、龙虎榜日榜与 ETF 份额动向:结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);历史频率读数,不是买卖建议;三榜数据日不同(两融 T+1),逐块标注",
  factors: "比较示例股票的动量或波动率与后续收益，查看有效样本、分组收益和秩相关。",
  style: "中证500 / 中证1000 / 国证2000 对沪深300 的 20 / 60 / 120 交易日窗口收益与超额(百分点):历史价格事实,不是信号、不荐股;对齐公共日不够的窗口如实留空,不显示成 0",
};

export function Quant() {
  // 当前分页由路由驱动(/quant/:tab),可以直接收藏、分享;不认识的参数回落到拥挤与趋同
  const { tab: tabParam } = useParams();
  const navigate = useNavigate();
  const tab: QuantTab = tabParam === "flows" || tabParam === "factors" || tabParam === "style" ? tabParam : "crowding";
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [busy, setBusy] = useState(false);

  return (
    <div>
      <PageHeader title="量化研究" subtitle={SUBTITLE[tab]} actions={tab !== "factors" && (
        <button type="button" onClick={() => setRefreshNonce((n) => n + 1)} disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
          <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} /> 刷新
        </button>
      )} />
      <PageTabs label="量化研究分页" value={tab} options={TABS}
        onChange={(t) => navigate(t === "crowding" ? "/quant" : `/quant/${t}`)} />
      {tab === "crowding"
        ? <CrowdingTab refreshNonce={refreshNonce} onBusy={setBusy} />
        : tab === "flows" ? <FlowTab refreshNonce={refreshNonce} onBusy={setBusy} />
        : tab === "factors" ? <FactorTab /> : <StyleTab refreshNonce={refreshNonce} onBusy={setBusy} />}
    </div>
  );
}

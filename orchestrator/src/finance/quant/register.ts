/**
 * 量化研究 MVP 的界面视图登记。和短线视图(../shortline/register.ts)分开放,合并上游时不打架。
 * 由 `../register_tasks.ts` 导入一次(提供 API 的入口才需要视图)。🔴 run 永不写盘。
 */
import { registerView } from "../../views.ts";
import { quantCrowding } from "./crowding.ts";
import { quantFlows } from "./flows.ts";
import { quantFactors } from "./factors.ts";
import { quantStyle } from "./style.ts";

registerView({ id: "quant_crowding", label: "量化研究 · 拥挤与趋同", run: quantCrowding });
registerView({ id: "quant_flows", label: "量化研究 · 资金与杠杆动向", run: quantFlows });
registerView({ id: "quant_factors", label: "量化研究 · 因子检验", run: quantFactors });
registerView({ id: "quant_style", label: "量化研究 · 风格检测", run: quantStyle });

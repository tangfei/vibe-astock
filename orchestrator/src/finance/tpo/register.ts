/**
 * 四度空间(研究工具)的界面视图登记。和量化研究视图(../quant/register.ts)分开放,合并上游时不打架。
 * 由 `../register_tasks.ts` 导入一次(提供 API 的入口才需要视图)。🔴 run 永不写盘。
 */
import { registerView } from "../../views.ts";
import { tpoProfile } from "./profile.ts";

registerView({ id: "tpo_profile", label: "四度空间", run: tpoProfile });
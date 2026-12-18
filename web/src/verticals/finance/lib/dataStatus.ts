/**
 * 数据源状态的界面契约(后端见 orchestrator/src/finance/data_status.ts,视图 `data_status`)。
 * 注册表 + 本机健康报告(.local/health)拼出的每端点一张状态卡;「重读」只是重拉服务端状态,不等同重测。
 * 类型沿前后端契约组织(同 calendar.ts 的模式),不把后端源码引入浏览器。
 * 纪律:视图里没给的就是「未验证 / 未知」,界面不补 0、不冒充健康;凭据只有布尔(是否配置),没有值。
 */
export type DataProbeStatus = "ok" | "partial" | "failed" | "timeout" | "crash" | "unverified";
export type DataCapability = "daily" | "quote" | "calendar" | "financial" | "shortline" | "other";

export interface DataStatusItem {
  endpoint: string;
  source: string;
  /** 首版展示分类,不控制数据路由 */
  capability: DataCapability;
  /** 注册表里声明过;false = 只在健康报告里出现 */
  declared: boolean;
  /** 凭据 readiness:true = 免凭据或已配置;false = 要凭据但没配;null = 未知(注册表外) */
  ready: boolean | null;
  probe_status: DataProbeStatus;
  checked_at: string | null;
  /** 数据日期:健康报告不记数据日期时是 null(显示「数据日期未知」),不编 */
  data_as_of: string | null;
  latency_ms: number | null;
  degraded: string | null;
  reason: string | null;
}
export interface DataStatusView {
  checked_at: string | null;
  sample_note: string;
  items: DataStatusItem[];
  gaps: string[];
}

export const PROBE_LABELS: Record<DataProbeStatus, string> = {
  ok: "正常", partial: "部分", failed: "失败", timeout: "超时", crash: "崩溃", unverified: "未验证",
};
export const CAPABILITY_LABELS: Record<DataCapability, string> = {
  daily: "日线 · 指标", quote: "行情", calendar: "日历", financial: "财务 · 资金", shortline: "短线", other: "其他",
};
export const CAPABILITY_ORDER: DataCapability[] = ["daily", "quote", "calendar", "financial", "shortline", "other"];

/** 凭据列文案:视图只给布尔,「免凭据」和「已配置」在这里分不开,也不假装分得开 */
export function readyLabel(ready: boolean | null): string {
  return ready === null ? "凭据未知" : ready ? "凭据就绪" : "凭据未配置";
}

/** 分组:按 CAPABILITY_ORDER 顺序归组(不字母序),组内按端点名排序 */
export function groupItems(items: readonly DataStatusItem[]): { capability: DataCapability; items: DataStatusItem[] }[] {
  return CAPABILITY_ORDER
    .map((capability) => ({ capability, items: items.filter((it) => it.capability === capability).sort((x, y) => x.endpoint.localeCompare(y.endpoint)) }))
    .filter((g) => g.items.length > 0);
}
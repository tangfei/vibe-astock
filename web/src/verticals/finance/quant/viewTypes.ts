/**
 * 量化研究 MVP 的视图结果(后端视图 quant_crowding / quant_flows / quant_style,GET /view/<id>)。
 * 界面只读:取不到的一律是 null / available false + reason,不是 0。
 */
// 三层钉死的视图结果接口(orchestrator 实现、web viewTypes.ts 照抄、整合层核对一致)
export interface CrowdingReading {
  key: string; label: string; value: number | null; unit: string;
  kind: "pct" | "count" | "score";
  percentile: number | null; sample_days: number; sample_note: string | null;
  formula: string;
}
export interface CrowdingStyleRow {
  code: string; name: string; available: boolean; reason: string | null;
  excess: { d20: number | null; d60: number | null; d120: number | null };
  window_note: string | null;
}
export interface CrowdingResult {
  date: string; available: boolean; reason: string | null;
  readings: CrowdingReading[];
  style: {
    pool: { available: boolean; reason: string | null; share: number | null; share_percentile: number | null; sample_days: number; sample_note: string | null; index_name: string };
    excess: CrowdingStyleRow[]; benchmark: string;
  };
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}
export interface FlowsMargin {
  available: boolean; reason: string | null; data_date: string | null;
  latest: { rzrqye: number | null; rzye: number | null; rqye: number | null; rzjme: number | null; rzye_float_pct: number | null } | null;
  rzjme_5d: number | null; rzjme_20d: number | null;
  float_pct_percentile: number | null; float_pct_sample_days: number; float_pct_sample_note: string | null;
  series_days: number;
}
export interface FlowsLhb {
  available: boolean; reason: string | null; date: string | null; count: number | null;
  /** net_buy 元(后端已从信封的万元换算);change_pct 当日涨跌幅 %(信封没给 = null,不造) */
  top: { code: string; name: string; net_buy: number | null; change_pct: number | null; reason: string | null }[];
  inst_note: string | null;
}
export interface FlowsEtf {
  available: boolean; reason: string | null; date: string | null; prev_date: string | null;
  rows: { code: string; name: string; shares_10k: number; prev_shares_10k: number; change_pct: number }[];
  excluded: { code: string; name: string; reason: string }[];
  coverage: number | null;
  sz: { available: boolean; reason: string | null; count: number | null; note: string };
}
export interface FlowsResult {
  date: string; available: boolean; reason: string | null;
  margin: FlowsMargin; lhb: FlowsLhb; etf: FlowsEtf;
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}
/** 风格检测:一个窗口一条读数;ret_pct 窗口收益 %、spread_pp 超额(百分点),没算出来都是 null + note 说明 */
export interface StyleWindowRead {
  window: number; ret_pct: number | null; spread_pp: number | null; note: string | null;
}
export interface StyleRow {
  code: string; name: string; available: boolean; reason: string | null;
  /** 对齐后最后一个公共交易日;没对齐上 = null */
  as_of: string | null;
  windows: StyleWindowRead[];
}
export interface StyleResult {
  date: string; available: boolean; reason: string | null;
  benchmark: { code: string; name: string };
  windows: number[]; common_days: number; settled: boolean;
  rows: StyleRow[];
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}

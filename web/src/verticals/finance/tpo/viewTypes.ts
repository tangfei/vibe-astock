/**
 * 四度空间(TPO / Market Profile)的视图结果(后端视图 tpo_profile,GET /view/tpo_profile)。
 * 界面只读:取不到的一律是 null / available false + reason,不是 0;分布是事后事实,不是信号;
 * 方向读数只给条件命中率(历史同结构日子的次日上涨率 + 样本数),是历史频率读数、不是预测。
 */
// 三层钉死的视图结果接口(orchestrator 实现、web viewTypes.ts 照抄、整合层核对一致)

/** calc.tpo.tpo_profile 的完整信封(后端 extra.result.profile 原样带出) */
export interface TpoCalcEnvelope {
  status: string; value: number | null; unit: string; reason: string | null; details: TpoDetails | null;
}
export interface TpoRow { idx: number; low: number; high: number; mid: number; count: number; letters: string[] }
export interface TpoColumn { index: number; letter: string; time: string }
export interface TpoDetails {
  bars: number;
  day: { low: number; high: number; mid: number; first_time: string; last_time: string };
  bucket: number; bucket_mode: string; base: number;
  rows: TpoRow[]; columns: TpoColumn[]; row_counts: number[]; total_letters: number;
  poc: { idx: number; low: number; high: number; mid: number; count: number; letters: string[] };
  value_area: { lo_idx: number; hi_idx: number; val: number; vah: number; letters: number; coverage: number; target: number };
  /** basis:minutes = 自首根 30 分钟(分钟档);first_bar = 首根 K 线高低(日 / 周 / 月档),页面须带口径标注 */
  ib: { minutes: number; first_time: string; bars: number; high: number; low: number; basis: string };
  hvn_rows: number[]; lvn_rows: number[];
  gaps: { from_idx: number; to_idx: number }[];
  params: Record<string, unknown>;
}
/** calc.tpo.conditional_up_rate 的信封(端点把 details 摊平到顶层;渲染照 components/DirectionReadCard) */
export interface TpoDirectionCondition { key: string; label: string; state: boolean; samples: number; up_rate: number | null; up_count: number | null }
export interface TpoDirection {
  status?: string; reason?: string | null;
  conditions?: TpoDirectionCondition[];
  lookback?: number; min_samples?: number; bars?: number;
  first_date?: string; last_date?: string;
}
export interface TpoResult {
  symbol: string; day: string; period: string; unit: string;
  available: boolean; reason: string | null; settled: boolean;
  bars: number | null;
  window: { first: string; last: string; bars: number } | null;
  profile: TpoCalcEnvelope | null;
  /** 方向读数(条件命中率):取不到 = null + direction_error 写明原因,不拿 0 冒充 */
  direction: TpoDirection | null; direction_error: string | null;
  gaps: string[]; summary: string; note: string; timeliness: string; source: string; generated_at: string;
}
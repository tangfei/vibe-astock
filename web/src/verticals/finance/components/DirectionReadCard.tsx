/** 方向读数卡:条件命中率(conditional_up_rate,calc/SPEC.md §2e)的统一渲染。
 *
 * 纪律:只放「条件 + 最新一根是否满足 + 历史同结构日子的次日上涨率 + 样本数」;
 * 样本不足如实报空,不拿小样本冒充概率;读数不是预测模型,也不构成买卖建议。
 * 四度空间 / 量化研究 / 短线实时动态共用这一张卡,口径与脚注只写一处。 */

export interface DirectionCondition {
  key: string;
  label: string;
  state: boolean;
  samples: number;
  up_rate: number | null;
  up_count: number | null;
}

export interface DirectionRead {
  status?: string;
  conditions?: DirectionCondition[];
  lookback?: number;
  min_samples?: number;
  bars?: number;
  first_date?: string;
  last_date?: string;
}

const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);

export function DirectionReadCard({
  direction,
  title = "方向读数 · 条件命中率",
  note,
}: {
  direction?: DirectionRead | null;
  title?: string;
  note?: string;
}) {
  const conditions = direction?.conditions ?? [];
  if (!conditions.length) return null;
  const minSamples = direction?.min_samples;
  return (
    <div className="mb-4 rounded-lg border border-border/60 p-3">
      <div className="mb-1 flex items-baseline gap-2">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-[11px] text-muted-foreground">
          历史同结构日子的次日上涨频率{direction?.first_date ? `(${direction.first_date} ~ ${direction.last_date})` : ""}
        </span>
      </div>
      {conditions.map((c) => (
        <div
          key={c.key}
          className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border/40 py-1.5 text-sm last:border-b-0"
        >
          <span className={c.state ? "text-danger" : "text-muted-foreground"}>{c.label}</span>
          <span className="text-[11px] text-muted-foreground">{c.state ? "最新一根满足" : "最新一根不满足"}</span>
          <span className="ml-auto font-medium">{pct(c.up_rate)}</span>
          <span className="text-[11px] text-muted-foreground">
            次日上涨率 · n={c.samples}
            {c.up_rate == null && minSamples != null ? `(不足 ${minSamples} 报空)` : ""}
          </span>
        </div>
      ))}
      <p className="mt-2 text-[11px] text-muted-foreground">
        条件命中率 = 窗口内同结构日中次日收涨(收盘 &gt; 前收)的比例,算式见 calc/SPEC.md §2e;
        历史频率读数,不是预测模型,也不构成买卖建议。
        {note ? ` ${note}` : ""}
      </p>
    </div>
  );
}
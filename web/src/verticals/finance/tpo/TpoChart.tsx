/**
 * TPO 网格图:行 = 价格桶(价高的在上),列 = 时间桶(字母 A、B、C…每根 K 线一列)。
 * 颜色全部取自 chartPalette(随主题换,亮暗两套都不写死色值);字母与列的对齐在 web 侧重建:
 * calc 信封里每列的字母唯一(column_letter 是单射),rows[].letters 按列序给出该行落到的字母,
 * 所以「行.letters 含列.字母」恰好就是「这根 K 线覆盖这个价格桶」—— 不必让 calc 再带一份坐标。
 * 缺口行(0 字母)照画空行,不藏;POC 行、价值区域行、HVN / LVN 行用底色与字重区分,图例在图下。
 */
import { usePalette } from "@/components/ui/chartPalette";
import type { TpoDetails } from "./viewTypes";

const ROW_H = 16;      // 行高(px)
const COL_W = 15;      // 列宽(px)
const GUTTER_L = 58;   // 左侧价格标签区
const GUTTER_R = 44;   // 右侧 POC / VAH / VAL 标记区
const HEAD_H = 14;     // 顶部字母行
const TIME_H = 14;     // 底部时间标签行
/** 底部时间标签最多画几个(每列都画会挤成一团) */
const TIME_LABELS = 8;

/** 数字展示:三位小数内去掉尾零(10.225 / 0.05 / 10);没值画「—」不画 0 */
export function fmtPrice(v: number | null | undefined): string {
  return typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : "—";
}

export function TpoChart({ d }: { d: TpoDetails }) {
  const p = usePalette();
  const rows = d.rows;
  const cols = d.columns;
  const n = rows.length;
  const width = GUTTER_L + cols.length * COL_W + GUTTER_R;
  const height = HEAD_H + n * ROW_H + TIME_H;
  const va = d.value_area;
  const hvn = new Set(d.hvn_rows);
  const lvn = new Set(d.lvn_rows);
  const timeStep = Math.max(1, Math.ceil(cols.length / TIME_LABELS));

  return (
    <div>
      <div className="overflow-x-auto">
        <svg width={width} height={height} role="img" aria-label={`TPO 网格:${n} 行价格桶 × ${cols.length} 列时间桶`} className="block">
          {/* 行:从上往下 = 行号从大到小(价高的在上) */}
          {Array.from({ length: n }, (_, i) => n - 1 - i).map((rowIdx, i) => {
            const row = rows[rowIdx];
            if (!row) return null; // 行号越界(信封残缺)时跳过这一行,不拿 undefined 冒充
            const top = HEAD_H + i * ROW_H;
            const midY = top + ROW_H / 2 + 3;
            const inVa = rowIdx >= va.lo_idx && rowIdx <= va.hi_idx;
            const isPoc = rowIdx === d.poc.idx;
            const set = new Set(row.letters);
            return (
              <g key={rowIdx}>
                {(isPoc || inVa) && (
                  <rect x={GUTTER_L} y={top} width={cols.length * COL_W} height={ROW_H}
                    fill={p.primary} fillOpacity={isPoc ? 0.2 : 0.08} />
                )}
                <line x1={GUTTER_L} y1={top + ROW_H} x2={GUTTER_L + cols.length * COL_W} y2={top + ROW_H} stroke={p.grid} strokeWidth={1} />
                {/* 左:价格桶中点 */}
                <text x={GUTTER_L - 4} y={midY} textAnchor="end" fontSize={8.5} fill={isPoc ? p.primary : p.text} fontWeight={isPoc ? 600 : 400}>
                  {fmtPrice(row.mid)}
                </text>
                {/* 右:POC / VAH / VAL 标记 */}
                {isPoc && <text x={GUTTER_L + cols.length * COL_W + 4} y={midY} fontSize={8} fill={p.primary} fontWeight={600}>POC</text>}
                {!isPoc && rowIdx === va.hi_idx && <text x={GUTTER_L + cols.length * COL_W + 4} y={midY} fontSize={8} fill={p.text}>VAH</text>}
                {!isPoc && rowIdx === va.lo_idx && <text x={GUTTER_L + cols.length * COL_W + 4} y={midY} fontSize={8} fill={p.text}>VAL</text>}
                {/* 格:字母(列的字母唯一 → includes 就是覆盖判定) */}
                {cols.map((col, j) => set.has(col.letter) ? (
                  <text key={j} x={GUTTER_L + j * COL_W + COL_W / 2} y={midY} textAnchor="middle" fontSize={9}
                    fill={isPoc ? p.primary : lvn.has(rowIdx) ? p.benchmark : p.text}
                    fontWeight={hvn.has(rowIdx) ? 600 : 400} opacity={lvn.has(rowIdx) ? 0.55 : 1}>
                    {col.letter}
                  </text>
                ) : null)}
              </g>
            );
          })}
          {/* 顶部:列字母 */}
          {cols.map((col, j) => (
            <text key={j} x={GUTTER_L + j * COL_W + COL_W / 2} y={HEAD_H - 4} textAnchor="middle" fontSize={8} fill={p.text}>
              {col.letter}
            </text>
          ))}
          {/* 底部:时间标签(每 timeStep 列一个 + 末列) */}
          {cols.map((col, j) => (j % timeStep === 0 || j === cols.length - 1) ? (
            <text key={j} x={GUTTER_L + j * COL_W + COL_W / 2} y={height - 3} textAnchor="middle" fontSize={8} fill={p.text}>
              {col.time}
            </text>
          ) : null)}
          <rect x={GUTTER_L} y={HEAD_H} width={cols.length * COL_W} height={n * ROW_H} fill="none" stroke={p.axis} strokeWidth={1} />
        </svg>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <i className="inline-block h-3 w-3 rounded-sm" style={{ backgroundColor: p.primary, opacity: 0.2 }} />POC 行(字母最多)
        </span>
        <span className="inline-flex items-center gap-1">
          <i className="inline-block h-3 w-3 rounded-sm" style={{ backgroundColor: p.primary, opacity: 0.08 }} />价值区域(70% 字母)
        </span>
        <span><b className="text-foreground">H</b> HVN 行字母加粗</span>
        <span><span className="opacity-55">L</span> LVN 行字母淡化</span>
        <span>空行 = 缺口(0 字母)</span>
        <span>行 = 价格桶(桶宽 {fmtPrice(d.bucket)}{d.bucket_mode === "auto" ? "·自动" : "·固定"}),列 = 时间桶(每根 K 线一列)</span>
      </div>
    </div>
  );
}
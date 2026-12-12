/**
 * 云图悬停时浮出的「行业个股排行」面板(2026-12-12 Simon:鼠标放上去可以看板块的排行,照大盘云图的读法)。
 * 排序逻辑是纯函数(treemapScale.rankRows / groupHeadline),这里只摆显示:
 * 组头给家数与涨 / 跌 / 平 / 停牌 + 面积加权涨跌幅,行给个股涨跌幅与面积口径值。
 * 🔴 停牌 / 没读到一律写「缺」,不当 0;面板只在悬停时出现,画布下的行业文字榜永远在(手机和降级靠它)。
 * 只报已发生的读数,不写「可关注」这类措辞。
 */
import { useState } from "react";
import { cn } from "@/lib/utils";
import { BTN_MINI } from "@/components/ui/btnStyles";
import { countColor, finite, pctColor, signed, yi } from "./format";
import { groupHeadline, rankRows, type RankDir, type RankKey } from "./treemapScale";
import type { TreemapStock } from "./viewTypes";

const SORTS: { key: RankKey; label: string }[] = [
  { key: "pct", label: "涨跌幅" },
  { key: "area", label: "面积" },
  { key: "name", label: "名称" },
];

/** 面板最多列几只(再多就滚,不撑破画布) */
const PANEL_MAX_ROWS = 50;

/**
 * 行业个股排行面板:组头聚合 + 排序切换 + 个股行。
 * 排序状态在面板自己手里(换行业时父级用 key 重挂,回到默认的涨跌幅降序)。
 */
export function GroupRankPanel({ industry, stocks, areaLabel }: { industry: string; stocks: TreemapStock[]; areaLabel: string }) {
  const [key, setKey] = useState<RankKey>("pct");
  const [dir, setDir] = useState<RankDir>("desc");
  const h = groupHeadline(stocks);
  const rows = rankRows(stocks, key, dir);
  return (
    <div className="w-[300px] max-w-[80vw] border border-border bg-card p-2 text-[12px]" aria-label={`行业个股排行 · ${industry}`}>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2">
        <b className="truncate text-[13px]">{industry}</b>
        <span className="text-[11px] text-muted-foreground">
          {h.count} 只 · 涨 <b className={countColor("up")}>{h.up}</b> · 跌 <b className={countColor("down")}>{h.down}</b> · 平 {h.flat} · 停牌 / 无报价 {h.suspended}
        </span>
      </div>
      <div className="mb-1 text-[11px] text-muted-foreground">
        {h.wpct === null ? "面积加权涨跌幅:没读到(不当 0)" : <>面积加权涨跌幅:<b className={cn(pctColor(h.wpct))}>{signed(h.wpct)}</b></>}
      </div>
      <div className="mb-1 flex flex-wrap gap-1" role="group" aria-label="排行排序">
        {SORTS.map((s) => (
          <button key={s.key} type="button" className={cn(BTN_MINI, key === s.key && "bg-secondary text-secondary-foreground")}
            aria-pressed={key === s.key}
            onClick={() => { if (key === s.key) setDir((d) => (d === "desc" ? "asc" : "desc")); else { setKey(s.key); setDir("desc"); } }}>
            {s.label}{key === s.key ? (dir === "desc" ? " ↓" : " ↑") : ""}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">这个分组一只都没读到。</p>
      ) : (
        <ul className="max-h-[240px] overflow-y-auto">
          {rows.slice(0, PANEL_MAX_ROWS).map((s, i) => {
            const pct = s.suspended || finite(s.pct) === null ? null : finite(s.pct);
            const area = finite(s.area);
            return (
              <li key={s.code} className="flex items-baseline justify-between gap-2 border-t border-border/40 py-0.5 tabular-nums">
                <span className="min-w-0 truncate">
                  <span className="mr-1 font-mono text-[10px] text-muted-foreground">{i + 1}</span>
                  {s.name || s.code}
                  <span className="ml-1 font-mono text-[10px] text-muted-foreground">{s.code}</span>
                </span>
                <span className="flex shrink-0 gap-2">
                  <span className={cn("w-[64px] text-right", pctColor(pct))}>{pct === null ? "缺" : signed(pct)}</span>
                  <span className="w-[72px] text-right font-mono text-muted-foreground" title={`${areaLabel}:${area === null ? "这一轮没读到,记「缺」" : yi(area)}`}>{area === null ? "缺" : yi(area)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > PANEL_MAX_ROWS && <p className="mt-1 text-[10px] text-muted-foreground">只列前 {PANEL_MAX_ROWS} 只,完整名单在画布下的行业聚合文字榜。</p>}
    </div>
  );
}
/**
 * 数据源状态面板(系统配置 → 数据源):只渲染容器交来的 `data_status` 视图。
 * 纪律:视图里没给的显示「未验证 / 未知 / 数据日期未知」,不补 0、不冒充健康;
 * 失败原因与降级说明照实展示(服务端已脱敏);缺口清单原样列出。
 */
import { CAPABILITY_LABELS, PROBE_LABELS, groupItems, readyLabel, type DataProbeStatus, type DataStatusItem, type DataStatusView } from "../lib/dataStatus.ts";

const STATUS_TONE: Record<DataProbeStatus, string> = {
  ok: "border-success/40 bg-success/10 text-success",
  partial: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300",
  failed: "border-destructive/40 bg-destructive/10 text-destructive",
  timeout: "border-destructive/40 bg-destructive/10 text-destructive",
  crash: "border-destructive/40 bg-destructive/10 text-destructive",
  unverified: "border-border text-muted-foreground",
};

function cellText(v: string | number | null, fallback: string): string {
  return v === null || v === "" || v === undefined ? fallback : String(v);
}

function ItemRow({ it }: { it: DataStatusItem }) {
  const note = it.degraded && it.reason ? `${it.degraded} · ${it.reason}` : (it.degraded ?? it.reason);
  return (
    <tr className="border-t border-border/60 align-top">
      <td className="px-2 py-1.5 font-mono text-xs">{it.endpoint}{it.declared ? "" : <span className="ml-1 text-muted-foreground">(注册表外)</span>}</td>
      <td className="px-2 py-1.5 text-xs text-muted-foreground">{it.source}</td>
      <td className="px-2 py-1.5"><span className={`inline-block rounded-md border px-1.5 py-0.5 text-[11px] ${STATUS_TONE[it.probe_status]}`}>{PROBE_LABELS[it.probe_status]}</span></td>
      <td className="px-2 py-1.5 text-xs text-muted-foreground">{readyLabel(it.ready)}</td>
      <td className="px-2 py-1.5 text-xs text-muted-foreground">{cellText(it.checked_at, "—")}</td>
      <td className="px-2 py-1.5 text-xs text-muted-foreground">{cellText(it.data_as_of, "数据日期未知")}</td>
      <td className="px-2 py-1.5 text-xs text-muted-foreground">{it.latency_ms === null ? "—" : `${it.latency_ms} ms`}</td>
      <td className="px-2 py-1.5 text-xs text-muted-foreground">{cellText(note, "—")}</td>
    </tr>
  );
}

export function DataStatusPanel({ view }: { view: DataStatusView }) {
  const groups = groupItems(view.items);
  return (
    <div>
      <p className="mb-2 text-xs text-muted-foreground">{view.sample_note}</p>
      {view.gaps.length > 0 && (
        <ul className="mb-3 space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-muted-foreground">
          {view.gaps.map((g, i) => <li key={i}>⚠️ {g}</li>)}
        </ul>
      )}
      {groups.map(({ capability, items }) => (
        <div key={capability} className="mb-4">
          <h3 className="mb-1 text-sm font-semibold">{CAPABILITY_LABELS[capability]}<span className="ml-2 text-xs font-normal text-muted-foreground">{items.length} 个端点</span></h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-2 py-1">端点</th>
                  <th className="px-2 py-1">来源</th>
                  <th className="px-2 py-1">状态</th>
                  <th className="px-2 py-1">凭据</th>
                  <th className="px-2 py-1">检查时间</th>
                  <th className="px-2 py-1">数据日期</th>
                  <th className="px-2 py-1">耗时</th>
                  <th className="px-2 py-1">说明</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => <ItemRow key={`${it.capability}:${it.endpoint}`} it={it} />)}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {groups.length === 0 && <p className="text-xs text-muted-foreground">注册表里还没有端点可列。</p>}
    </div>
  );
}
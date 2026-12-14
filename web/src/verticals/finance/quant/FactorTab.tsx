import { useEffect, useRef, useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { LoadingVeil } from "@/components/ui/LoadingVeil";
import { backend } from "@/lib/backend";

interface FactorReply {
  reason: string | null;
  result: {
    start: string; signal_day: string; entry: string; exit: string;
    requested: number; excluded: string[]; rank_ic: number | null;
    high_return_pct: number | null; low_return_pct: number | null; group_size: number;
    rows: { code: string; name?: string; value_pct: number; return_pct: number }[];
  } | null;
}

const percent = (n: number | null) => n === null ? "样本不足或分组并列" : `${n.toFixed(2)}%`;

export function FactorTab() {
  const [factor, setFactor] = useState("momentum");
  const [date, setDate] = useState("");
  const [reply, setReply] = useState<FactorReply | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function run() {
    const request = new AbortController();
    active.current?.abort();
    active.current = request;
    setBusy(true);
    setError("");
    setReply(null);
    try {
      const result = await backend.quantFactors<FactorReply>(factor, date, request.signal);
      if (!request.signal.aborted) setReply(result);
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const result = reply?.result;
  return <GlassCard className="relative space-y-4">
    <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <label className="grid gap-1 text-sm">因子<select value={factor} onChange={(e) => setFactor(e.target.value)} disabled={busy} className="rounded border bg-background p-2"><option value="momentum">20 日动量</option><option value="volatility">20 日日收益波动率</option></select></label>
      <label className="grid gap-1 text-sm">评估截止日<input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} className="rounded border bg-background p-2" /></label>
      <button className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50" disabled={busy}>运行检验</button>
    </form>
    <p className="text-xs text-muted-foreground">截止日留空时使用最近已完成的交易日。固定 10 只示例股票只用于演示一组历史截面，未覆盖全市场与退市样本。</p>
    {(error || reply?.reason) && <p role="alert" className="text-sm text-destructive">{error || reply?.reason}</p>}
    {result && <>
      <p className="text-sm">因子窗口 {result.start} 至 {result.signal_day} · 收益窗口 {result.entry} 至 {result.exit} · 有效样本 {result.rows.length}/{result.requested}</p>
      <p className="text-sm">Rank IC {result.rank_ic === null ? "样本不足或秩无变化" : result.rank_ic.toFixed(3)} · 高值组 {percent(result.high_return_pct)} · 低值组 {percent(result.low_return_pct)}{result.group_size > 0 && `（每组 ${result.group_size} 只）`}</p>
      <p className="text-xs text-muted-foreground">来源为同花顺金融数据 API 的前复权日线。按因子日之后的收盘价起算 5 个交易日收益，未扣费用或滑点。Rank IC 为因子值和后续收益的 Spearman 秩相关。</p>
      {result.excluded.length > 0 && <p className="text-xs text-muted-foreground">日线缺失或无成交的标的已排除：{result.excluded.join("、")}</p>}
      <div className="overflow-auto">
        <table className="w-full text-left text-sm">
          <thead><tr><th scope="col">证券代码</th><th scope="col">股票名称</th><th scope="col">因子值</th><th scope="col">后续收益</th></tr></thead>
          <tbody>{result.rows.map((r) => (
            <tr className="border-t" key={r.code}>
              <td className="whitespace-nowrap">{r.code}</td>
              <td className="whitespace-nowrap">{r.name ?? "—"}</td>
              <td>{percent(r.value_pct)}</td>
              <td>{percent(r.return_pct)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </>}
    <LoadingVeil show={busy} label="正在检验因子…" />
  </GlassCard>;
}

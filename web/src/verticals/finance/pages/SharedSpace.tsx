import { useCallback, useEffect, useState } from "react";
import { backend, type SharedItem, type AccessMe } from "@/lib/backend";
import { GlassCard } from "@/components/ui/GlassCard";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";

export function SharedItems({ items, me, onRevoke }: { items: SharedItem[]; me: AccessMe; onRevoke: (id: string) => void }) {
  return <div className="grid gap-4">{items.length === 0 && <GlassCard><p className="text-sm text-muted-foreground">暂无共享内容。发布自己的研究记录，或等待其他用户与你共享。</p></GlassCard>}{items.map((item) => <GlassCard key={item.id}><div className="flex items-start justify-between gap-4"><div><h2 className="font-semibold">{item.title}</h2><p className="mt-1 text-xs text-muted-foreground">{item.owner_name} · {new Date(item.created_at).toLocaleString("zh-CN")} · {item.audience.includes("*") ? "全体用户可见" : "指定用户可见"} · 只读快照</p></div>{(item.owner_id === me.spaceId || me.role === "admin") && <button onClick={() => onRevoke(item.id)} className="shrink-0 rounded border border-border px-3 py-1 text-xs">撤回共享</button>}</div><details className="mt-4"><summary className="cursor-pointer text-sm text-primary">阅读正文</summary><div className="prose prose-sm mt-4 max-w-none dark:prose-invert"><ReactMarkdown remarkPlugins={[remarkGfm]} components={noRemoteImages}>{item.body}</ReactMarkdown></div></details></GlassCard>)}</div>;
}

export function SharedSpace() {
  const [items, setItems] = useState<SharedItem[]>([]);
  const [me, setMe] = useState<AccessMe | null>(null);
  const [sources, setSources] = useState<{ key: string; title: string; source: { kind: string; id: string } | { run_id: string } }[]>([]);
  const [users, setUsers] = useState<{ id: string; username: string }[]>([]);
  const [sourceKey, setSourceKey] = useState("");
  const [audience, setAudience] = useState("*");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [shared, identity, directory, ledger, runs] = await Promise.all([backend.sharedItems(), backend.accessMe(), backend.directory(), backend.ledger(), backend.runs()]);
      setItems(shared.items); setMe(identity); setUsers(directory.accounts);
      setSources([...(ledger.records.note ?? []).map((r) => ({ key: `record:${r.id}`, title: String(r.title ?? r.id), source: { kind: "note", id: r.id } })), ...runs.filter((r) => r.status === "complete").map((r) => ({ key: `run:${r.run_id}`, title: `研究报告 · ${r.run_id}`, source: { run_id: r.run_id } }))]);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (job: () => Promise<unknown>) => { setBusy(true); setError(""); try { await job(); await load(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  return <div><h1 className="text-2xl font-semibold">共享空间</h1><p className="mb-6 mt-2 text-sm text-muted-foreground">分享研究，保留自己的空间。发布的是只读快照，后续修改不会自动同步。</p>
    <GlassCard className="mb-6"><h2 className="font-semibold">发布我的研究</h2><p className="mt-1 text-xs text-muted-foreground">选择研究记录或已完成报告。持仓与交易日志不能发布。</p><form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const selected = sources.find((s) => s.key === sourceKey); if (selected) void run(() => backend.shareItem(selected.source, [audience])); }}>
      <label className="min-w-0 flex-1 text-xs">选择内容<select aria-label="选择共享内容" required value={sourceKey} onChange={(e) => setSourceKey(e.target.value)} className="mt-2 block w-full rounded-lg border border-border bg-background p-2 text-sm"><option value="">请选择自己的研究记录或报告</option>{sources.map((s) => <option key={s.key} value={s.key}>{s.title}</option>)}</select></label>
      <label className="text-xs">共享范围<select aria-label="共享范围" value={audience} onChange={(e) => setAudience(e.target.value)} className="mt-2 block rounded-lg border border-border bg-background p-2 text-sm"><option value="*">全体用户</option>{users.filter((u) => u.id !== me?.spaceId).map((u) => <option key={u.id} value={u.id}>仅 {u.username}</option>)}</select></label><button disabled={busy || !sourceKey} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">{busy ? "处理中…" : "发布共享"}</button>
    </form></GlassCard>{error && <p role="alert" className="mb-4 text-sm text-destructive">{error}<button className="ml-3 underline" onClick={() => void load()}>重试</button></p>}{loading ? <p role="status">正在读取共享空间…</p> : me && <SharedItems items={items} me={me} onRevoke={async (id) => { if (await askConfirm({ title: "撤回共享", message: "撤回后其他用户将无法继续访问，确定撤回？", danger: true, confirmLabel: "撤回" })) await run(() => backend.revokeShare(id)); }} />}</div>;
}

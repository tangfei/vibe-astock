import { useCallback, useEffect, useState } from "react";
import { Users, UserPlus, RefreshCw, LoaderCircle } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { BTN_GHOST } from "@/components/ui/btnStyles";
import { backend, type AccessMe, type AccessRole, type PageAccountRow, type RefreshLogRow } from "@/lib/backend";

type Patch = { role?: AccessRole; disabled?: boolean; password?: string };
const roleLabel = (role: AccessRole) => role === "admin" ? "管理员" : "普通用户";
const when = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
export interface AccessUsersPanelProps {
  me: AccessMe;
  accounts: PageAccountRow[];
  loading: boolean;
  error: string;
  busy: boolean;
  rows: RefreshLogRow[];
  onAddAccount: (username: string, password: string, role: AccessRole) => void;
  onUpdateAccount: (id: string, patch: Patch) => void;
  onRevokeAccount: (id: string) => void;
  onRefresh: () => void;
}

export function AccessUsersPanel({ me, accounts, loading, error, busy, rows, onAddAccount, onUpdateAccount, onRevokeAccount, onRefresh }: AccessUsersPanelProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<AccessRole>("member");
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [resetId, setResetId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  return <GlassCard>
    <div className="mb-2 flex items-center gap-2"><Users className="h-4 w-4 text-primary" /><h2 className="font-semibold">账户与权限</h2><span className="ml-auto text-xs text-muted-foreground">{me.actor} · {roleLabel(me.role)}</span></div>
    <p className="mb-5 text-xs leading-relaxed text-muted-foreground">仅管理员可以添加账户。每位用户的数据空间独立保存；停用账户保留数据，恢复后可继续使用。</p>
    {error && <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{error}<button className={BTN_GHOST} onClick={onRefresh}><RefreshCw className="h-3.5 w-3.5" />重试</button></div>}
    <form className="mb-5 flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); if (!username.trim() || password.length < 8 || busy) return; onAddAccount(username.trim(), password, role); setPassword(""); }}>
      <label className="text-xs">用户名<input aria-label="账户用户名" className="mt-2 block w-44 rounded-lg border border-border bg-background/60 px-3 py-2 text-sm" required maxLength={40} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" placeholder="字母、数字、_ . -" /></label>
      <label className="text-xs">密码<input aria-label="账户密码" className="mt-2 block w-44 rounded-lg border border-border bg-background/60 px-3 py-2 text-sm" required minLength={8} maxLength={128} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label>
      <label className="text-xs">角色<select aria-label="账户角色" className="mt-2 block rounded-lg border border-border bg-background/60 px-3 py-2 text-sm" value={role} onChange={(e) => setRole(e.target.value as AccessRole)}><option value="member">普通用户</option><option value="admin">管理员</option></select></label>
      <button type="submit" disabled={busy || !username.trim() || password.length < 8} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">{busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}添加账户</button>
    </form>
    {loading ? <p role="status" className="py-4 text-sm text-muted-foreground">正在读取账户…</p> : !accounts.length && !error ? <p className="py-4 text-sm text-muted-foreground">暂无账户。</p> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-sm"><thead><tr className="text-left text-xs text-muted-foreground"><th className="py-2 font-medium">用户名</th><th className="font-medium">角色</th><th className="font-medium">状态</th><th className="font-medium">创建时间</th><th className="font-medium">最近登录</th><th className="text-right font-medium">操作</th></tr></thead><tbody>
      {accounts.map((account) => <tr key={account.id} className="border-t border-border/50"><td className="py-3 font-mono">{account.username}</td><td>{roleLabel(account.role)}</td><td className={account.disabled ? "text-destructive" : "text-muted-foreground"}>{account.disabled ? "已停用" : "正常"}</td><td className="text-xs text-muted-foreground">{when(account.created_at)}</td><td className="text-xs text-muted-foreground" title={account.last_login_at ? undefined : "没登录过,或这次升级之前的登录没记时间"}>{account.last_login_at ? when(account.last_login_at) : "无记录"}</td><td className="text-right"><div className="inline-flex gap-1">
        <button disabled={busy} className={BTN_GHOST} onClick={() => onUpdateAccount(account.id, { role: account.role === "admin" ? "member" : "admin" })}>{account.role === "admin" ? "降为普通用户" : "提为管理员"}</button>
        <button disabled={busy} className={BTN_GHOST} onClick={() => onUpdateAccount(account.id, { disabled: !account.disabled })}>{account.disabled ? "恢复账户" : "停用账户"}</button>
        <button disabled={busy} className={BTN_GHOST} onClick={() => { setResetId(account.id); setResetPassword(""); }}>重置密码</button>
        <button disabled={busy} className={`${BTN_GHOST} text-destructive`} onClick={() => { if (revokeId === account.id) { setRevokeId(null); onRevokeAccount(account.id); } else setRevokeId(account.id); }}>{revokeId === account.id ? "再按一次撤销" : "撤销"}</button>
      </div></td></tr>)}
    </tbody></table></div>}
    {resetId && <form className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-border p-3" onSubmit={(e) => { e.preventDefault(); if (resetPassword.length < 8 || busy) return; onUpdateAccount(resetId, { password: resetPassword }); setResetId(null); setResetPassword(""); }}><label className="text-xs">为 {accounts.find((a) => a.id === resetId)?.username} 设置新密码<input aria-label="重置后的新密码" className="mt-2 block rounded border border-border bg-background p-2" type="password" required minLength={8} maxLength={128} value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} autoComplete="new-password" /></label><button disabled={busy} className={BTN_GHOST} type="submit">确认重置</button><button className={BTN_GHOST} type="button" onClick={() => { setResetId(null); setResetPassword(""); }}>取消</button></form>}
    <details className="mt-5 border-t border-border pt-4"><summary className="cursor-pointer text-xs text-muted-foreground">刷新账本 · 最近 {rows.length} 条</summary><div className="mt-3 grid gap-2">{rows.map((row) => <p key={row.id} className="text-xs text-muted-foreground">{when(row.created_at)} · {row.actor} · {row.endpoint} · {row.outcome === "ok" ? "成功" : "失败"}</p>)}</div></details>
  </GlassCard>;
}

export function AccessUsersCard({ me }: { me: AccessMe }) {
  const [accounts, setAccounts] = useState<PageAccountRow[] | null>(null);
  const [rows, setRows] = useState<RefreshLogRow[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const [a, log] = await Promise.all([backend.accessAccounts(), backend.accessRefreshLog()]); setAccounts(a.accounts); setRows(log.rows); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { if (me.role === "admin") void load(); }, [load, me.role]);
  const run = async (job: () => Promise<unknown>) => { setBusy(true); try { await job(); await load(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  return <AccessUsersPanel me={me} accounts={accounts ?? []} loading={accounts === null && !error} error={error} busy={busy} rows={rows} onRefresh={() => void load()} onAddAccount={(username, password, role) => void run(() => backend.accessAddAccount(username, password, role))} onUpdateAccount={(id, patch) => void run(() => backend.updateAccount(id, patch))} onRevokeAccount={(id) => void run(() => backend.accessRevokeAccount(id))} />;
}

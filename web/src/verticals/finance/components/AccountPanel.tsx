import { useState } from "react";
import { backend, type AccessMe } from "@/lib/backend";
import { GlassCard } from "@/components/ui/GlassCard";

export function AccountPanel({ me }: { me: AccessMe }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const logout = async () => { setBusy(true); try { await backend.logout(); window.dispatchEvent(new Event("vra:logout")); window.location.replace("/"); } catch (e) { setError(String(e)); setBusy(false); } };
  return <GlassCard className="mb-5"><div className="flex items-center justify-between gap-3"><div><h3 className="font-semibold">我的账户 · {me.actor}</h3><p className="mt-1 text-xs text-muted-foreground">{me.role === "admin" ? "管理员" : "普通用户"} · 个人数据独立保存，公共行情共享。</p></div><button className="rounded-lg border border-border px-3 py-2 text-sm" onClick={() => void logout()} disabled={busy}>退出登录</button></div>
    {me.spaceId !== "owner" && <details className="mt-4 border-t border-border pt-3"><summary className="cursor-pointer text-sm">修改密码</summary><form className="mt-3 grid max-w-md gap-3" onSubmit={(e) => { e.preventDefault(); if (password !== confirm) { setError("两次新密码不一致"); return; } setBusy(true); setError(""); void backend.changePassword(current, password).then(() => { window.dispatchEvent(new Event("vra:logout")); window.location.replace("/"); }).catch((err) => { setError(String(err)); setBusy(false); }); }}>
      <label className="text-xs">当前密码<input required className="mt-1 block w-full rounded border border-border bg-background p-2" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
      <label className="text-xs">新密码<input required minLength={8} maxLength={128} className="mt-1 block w-full rounded border border-border bg-background p-2" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <label className="text-xs">确认新密码<input required className="mt-1 block w-full rounded border border-border bg-background p-2" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
      <p className="text-xs text-muted-foreground">修改后需要重新登录。</p><button disabled={busy} className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground">保存新密码</button>
    </form></details>}{error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}</GlassCard>;
}

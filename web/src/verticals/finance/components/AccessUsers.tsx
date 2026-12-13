import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, LoaderCircle, RefreshCw, UserPlus, Users, X } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { BTN_GHOST } from "@/components/ui/btnStyles";
import { backend, type AccessMe, type AccessRole, type BetaUserRow, type PageAccountRow, type RefreshLogRow } from "@/lib/backend";

/**
 * 系统配置 → 用户管理(2026-12-12,内测朋友用):管理员加人、撤销、提权降权、看刷新账本;
 * 同页还有「页面账户」(2026-12-12 起):用户名 + 密码登录页面的账户,管理员建与撤销。
 * 后端 /access/* 只对管理员放行;x-vra-role 由页面服务器的门附上,直连按部署者本人算。
 *
 * 🔴 邀请口令明文只在「添加」的响应里给这一次(库里只存哈希):界面显示后提醒部署者转给对方并收好,
 *    不落盘、不进 AI 上下文。撤销后最多晚一个缓存窗口(30 秒)失效。
 * 🔴 页面账户的密码只存在请求里(库里只存 scrypt 哈希):表单用完即弃,不写进任何列表响应。
 * 🔴 分两层:AccessUsersPanel 只收数据与回调(界面测试渲染它断言看得到的内容),
 *    AccessUsersCard 负责取数与动作 —— 渲染测试只跑首屏,useEffect 不发请求。
 */

const roleLabel = (r: AccessRole) => (r === "admin" ? "管理员" : "普通用户");
const fmtWhen = (iso: string | null) =>
  iso == null ? "还没用过" : new Date(iso).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

export interface AccessUsersPanelProps {
  me: AccessMe;
  users: BetaUserRow[];
  loading: boolean;
  /** 取数或动作的失败原因:写出来,不显示成空列表 */
  error: string;
  rows: RefreshLogRow[];
  /** 刚加的用户的一次性邀请口令;null = 没刚加过(或已收好关掉) */
  newToken: { name: string; role: AccessRole; token: string } | null;
  busy: boolean;
  onAdd: (name: string, role: AccessRole) => void;
  onRevoke: (id: string) => void;
  onSetRole: (id: string, role: AccessRole) => void;
  onCloseToken: () => void;
  onRefresh: () => void;
  /** 页面账户(用户名 + 密码登录):名单与动作 */
  accounts: PageAccountRow[];
  accountsLoading: boolean;
  onAddAccount: (username: string, password: string, role: AccessRole) => void;
  onRevokeAccount: (id: string) => void;
  onUpdateAccount?: (id: string, patch: { role?: AccessRole; disabled?: boolean; password?: string }) => void;
}

export function AccessUsersPanel({ me, users, loading, error, rows, newToken, busy, onAdd, onRevoke, onSetRole, onCloseToken, onRefresh,
  accounts, accountsLoading, onAddAccount, onRevokeAccount, onUpdateAccount }: AccessUsersPanelProps) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<AccessRole>("member");
  /** 撤销按两次才生效(和删流水一个规矩):第一次变成「再按一次撤销」 */
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [acctUser, setAcctUser] = useState("");
  const [acctPass, setAcctPass] = useState("");
  const [acctRole, setAcctRole] = useState<AccessRole>("member");
  const [confirmRevokeAcct, setConfirmRevokeAcct] = useState<string | null>(null);
  const [resetId, setResetId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState("");

  const submit = () => {
    const n = name.trim();
    if (!n || busy) return;
    onAdd(n, role);
  };

  const submitAccount = () => {
    const u = acctUser.trim();
    // 与后端同一条规矩:用户名 1–40 位安全字符、密码至少 8 位 —— 界面先拦一道,后端还会再验
    if (!u || acctPass.length < 8 || busy) return;
    onAddAccount(u, acctPass, acctRole);
  };

  return (
    <GlassCard>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <Users className="h-4 w-4 text-primary" />
        <h3 className="font-semibold">用户管理</h3>
        <span className="ml-auto text-xs text-muted-foreground">
          当前身份:{me.actor} · {roleLabel(me.role)}
        </span>
      </div>
      <p className="mb-4 text-xs leading-relaxed text-muted-foreground">每位用户拥有独立的数据空间；管理员管理账户、权限与系统配置。</p>
      <details className="mb-4"><summary className="cursor-pointer text-xs text-muted-foreground">兼容旧邀请口令</summary>
      <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
        给内测朋友起个名字、生成邀请口令,对方贴进登录页(或完整链接里 <span className="font-mono">access=</span> 后面)就能进门。
        普通用户能用全部功能、管不了用户;管理员可以加人、撤销、提权降权、看刷新账本。
      </p>

      {/* 加一个用户 */}
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div>
          <label className="mb-1 block text-xs text-muted-foreground" htmlFor="vra-new-user">名字</label>
          <input id="vra-new-user" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="如:小明"
            aria-label="内测用户名字" autoComplete="off"
            onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
            className="w-40 rounded-lg border border-border bg-background/60 px-3 py-2 text-sm outline-none focus:border-primary/50" />
        </div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground" htmlFor="vra-new-user-role">角色</label>
          <select id="vra-new-user-role" value={role} onChange={(e) => setRole(e.target.value === "admin" ? "admin" : "member")}
            className="rounded-lg border border-border bg-background/60 px-3 py-2 text-sm outline-none focus:border-primary/50">
            <option value="member">普通用户</option>
            <option value="admin">管理员</option>
          </select>
        </div>
        <button onClick={submit} disabled={busy || !name.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary/15 px-4 py-2 text-sm font-medium text-primary ring-1 ring-primary/30 hover:bg-primary/25 disabled:cursor-not-allowed disabled:opacity-60">
          {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} 添加用户
        </button>
      </div>

      {/* 一次性邀请口令:只显示这一次 */}
      {newToken && (
        <div role="status" className="mb-4 rounded-lg border border-primary/30 bg-primary/5 p-3">
          <div className="flex items-start gap-2">
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <p className="text-xs leading-relaxed">
                <b className="text-foreground">「{newToken.name}」({roleLabel(newToken.role)})</b> 的邀请口令 ——
                <b className="text-foreground">只显示这一次</b>,库里只存哈希。转给对方后自己收好:
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md bg-background/60 px-2 py-1.5 font-mono text-xs">{newToken.token}</code>
                <button onClick={() => { void navigator.clipboard?.writeText(newToken.token).catch(() => {}); }}
                  className={BTN_GHOST}><Copy className="h-3.5 w-3.5" /> 复制</button>
                <button onClick={onCloseToken} className={BTN_GHOST}><X className="h-3.5 w-3.5" /> 收好了</button>
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                对方把这串贴进登录页,或接在完整链接的 access= 后面;撤销后最多 30 秒内失效。口令别写进仓库、截图或公开频道。
              </p>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span className="min-w-0 flex-1">{error}</span>
          <button onClick={onRefresh} className={BTN_GHOST}><RefreshCw className="h-3.5 w-3.5" /> 重试</button>
        </div>
      )}

      {/* 用户列表 */}
      {loading && !error ? (
        <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><LoaderCircle className="h-4 w-4 animate-spin" /> 正在读用户列表…</p>
      ) : users.length === 0 && !error ? (
        <p className="py-4 text-sm text-muted-foreground">还没有内测用户 —— 在上面起个名字加一个。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">名字</th>
                <th className="py-1.5 pr-3 font-medium">角色</th>
                <th className="py-1.5 pr-3 font-medium">状态</th>
                <th className="py-1.5 pr-3 font-medium">加入</th>
                <th className="py-1.5 pr-3 font-medium">最近进门</th>
                <th className="py-1.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className={u.revoked ? "border-t border-border/40 text-muted-foreground/70" : "border-t border-border/40"}>
                  <td className="py-2 pr-3">{u.display_name}</td>
                  <td className="py-2 pr-3">
                    <span className={u.role === "admin" ? "rounded bg-primary/15 px-1.5 py-0.5 text-[11px] text-primary" : "rounded bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground"}>
                      {roleLabel(u.role)}
                    </span>
                  </td>
                  <td className="py-2 pr-3">{u.revoked ? "已撤销" : "在用"}</td>
                  <td className="py-2 pr-3 text-xs text-muted-foreground">{fmtWhen(u.created_at)}</td>
                  <td className="py-2 pr-3 text-xs text-muted-foreground">{fmtWhen(u.last_seen_at)}</td>
                  <td className="py-2 text-right">
                    {u.revoked ? (
                      <span className="text-xs text-muted-foreground/60">—</span>
                    ) : (
                      <div className="inline-flex gap-1.5">
                        <button onClick={() => onSetRole(u.id, u.role === "admin" ? "member" : "admin")} disabled={busy}
                          className={BTN_GHOST}>{u.role === "admin" ? "降为普通用户" : "提为管理员"}</button>
                        <button onClick={() => { if (confirmRevoke === u.id) { setConfirmRevoke(null); onRevoke(u.id); } else setConfirmRevoke(u.id); }}
                          disabled={busy}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-destructive ring-1 ring-destructive/30 hover:bg-destructive/10 disabled:opacity-60 ${confirmRevoke === u.id ? "bg-destructive/10" : ""}`}>
                          {confirmRevoke === u.id ? "再按一次撤销" : "撤销"}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      </details>
      {/* 账户管理 */}
      <div className="mt-6 border-t border-border/60 pt-4">
        <div className="mb-1 flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-primary" />
          <h4 className="text-sm font-semibold">页面账户</h4>
        </div>
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          用户名与密码用于登录。停用后保留数据，恢复后可继续使用；撤销账户不会将其数据交给同名新账户。
        </p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="vra-new-account-user">用户名</label>
            <input id="vra-new-account-user" value={acctUser} onChange={(e) => setAcctUser(e.target.value)} maxLength={40}
              placeholder="字母、数字、_ . -" aria-label="页面账户用户名" autoComplete="off"
              className="w-40 rounded-lg border border-border bg-background/60 px-3 py-2 text-sm outline-none focus:border-primary/50" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="vra-new-account-pass">密码</label>
            <input id="vra-new-account-pass" type="password" value={acctPass} onChange={(e) => setAcctPass(e.target.value)}
              aria-label="页面账户密码" autoComplete="new-password"
              className="w-40 rounded-lg border border-border bg-background/60 px-3 py-2 text-sm outline-none focus:border-primary/50" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="vra-new-account-role">角色</label>
            <select id="vra-new-account-role" value={acctRole} onChange={(e) => setAcctRole(e.target.value === "admin" ? "admin" : "member")}
              className="rounded-lg border border-border bg-background/60 px-3 py-2 text-sm outline-none focus:border-primary/50">
              <option value="member">普通用户</option>
              <option value="admin">管理员</option>
            </select>
          </div>
          <button onClick={submitAccount} disabled={busy || !acctUser.trim() || acctPass.length < 8}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary/15 px-4 py-2 text-sm font-medium text-primary ring-1 ring-primary/30 hover:bg-primary/25 disabled:cursor-not-allowed disabled:opacity-60">
            {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} 添加账户
          </button>
        </div>
        {accountsLoading && !error ? (
          <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground"><LoaderCircle className="h-4 w-4 animate-spin" /> 正在读页面账户…</p>
        ) : accounts.length === 0 && !error ? (
          <p className="py-2 text-sm text-muted-foreground">还没有页面账户 —— 在上面加一个。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1.5 pr-3 font-medium">用户名</th>
                  <th className="py-1.5 pr-3 font-medium">角色</th>
                  <th className="py-1.5 pr-3 font-medium">加入</th>
                  <th className="py-1.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-t border-border/40">
                    <td className="py-2 pr-3 font-mono">{a.username}{a.disabled && <span className="ml-2 text-xs text-destructive">已停用</span>}</td>
                    <td className="py-2 pr-3">
                      <span className={a.role === "admin" ? "rounded bg-primary/15 px-1.5 py-0.5 text-[11px] text-primary" : "rounded bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground"}>
                        {roleLabel(a.role)}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-xs text-muted-foreground">{fmtWhen(a.created_at)}</td>
                    <td className="py-2 text-right">
                      {onUpdateAccount && <span className="mr-2 inline-flex flex-wrap gap-2">
                        <button disabled={busy} className={BTN_GHOST} onClick={() => onUpdateAccount(a.id, { role: a.role === "admin" ? "member" : "admin" })}>{a.role === "admin" ? "降为普通用户" : "提为管理员"}</button>
                        <button disabled={busy} className={BTN_GHOST} onClick={() => onUpdateAccount(a.id, { disabled: !a.disabled })}>{a.disabled ? "恢复账户" : "停用账户"}</button>
                        <button disabled={busy} className={BTN_GHOST} onClick={() => { setResetId(a.id); setResetPassword(""); }}>重置密码</button>
                      </span>}
                      <button onClick={() => { if (confirmRevokeAcct === a.id) { setConfirmRevokeAcct(null); onRevokeAccount(a.id); } else setConfirmRevokeAcct(a.id); }}
                        disabled={busy}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-destructive ring-1 ring-destructive/30 hover:bg-destructive/10 disabled:opacity-60 ${confirmRevokeAcct === a.id ? "bg-destructive/10" : ""}`}>
                        {confirmRevokeAcct === a.id ? "再按一次撤销" : "撤销"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {resetId && <form className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-border p-3" onSubmit={(e) => { e.preventDefault(); if (resetPassword.length >= 8) { onUpdateAccount?.(resetId, { password: resetPassword }); setResetPassword(""); setResetId(null); } }}>
          <label className="text-xs">为 {accounts.find((a) => a.id === resetId)?.username} 设置新密码<input className="ml-2 rounded border border-border bg-background p-2" aria-label="重置后的新密码" type="password" minLength={8} maxLength={128} required autoComplete="new-password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} /></label>
          <button disabled={busy} className={BTN_GHOST} type="submit">确认重置</button><button type="button" className={BTN_GHOST} onClick={() => { setResetId(null); setResetPassword(""); }}>取消</button>
        </form>}
      </div>

      {/* 刷新账本:谁在什么时候真取了数(读快照不算) */}
      <details className="mt-4 rounded-xl border border-border/60 bg-card/20 p-3">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          刷新账本 —— 谁真取过数,最近 {rows.length} 条
        </summary>
        {rows.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">还没有刷新记录。</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[480px] text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1 pr-3 font-medium">时间</th>
                  <th className="py-1 pr-3 font-medium">谁</th>
                  <th className="py-1 pr-3 font-medium">端点</th>
                  <th className="py-1 font-medium">结果</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-border/40">
                    <td className="py-1.5 pr-3 text-muted-foreground">{fmtWhen(r.created_at)}</td>
                    <td className="py-1.5 pr-3">{r.actor}</td>
                    <td className="py-1.5 pr-3 font-mono">{r.endpoint}</td>
                    <td className={r.outcome === "ok" ? "py-1.5 text-success" : "py-1.5 text-destructive"}>{r.outcome === "ok" ? "成功" : "失败"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </GlassCard>
  );
}

/** 容器:替面板取数(用户列表 + 页面账户 + 刷新账本)并把动作接回后端;数据没到就显示「正在读」 */
export function AccessUsersCard({ me }: { me: AccessMe }) {
  const [users, setUsers] = useState<BetaUserRow[] | null>(null);
  const [accounts, setAccounts] = useState<PageAccountRow[] | null>(null);
  const [rows, setRows] = useState<RefreshLogRow[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newToken, setNewToken] = useState<{ name: string; role: AccessRole; token: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [u, l, a] = await Promise.all([backend.accessUsers(), backend.accessRefreshLog(), backend.accessAccounts()]);
      setUsers(u.users); setRows(l.rows); setAccounts(a.accounts); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  /** 动作统一排队:做完重读列表;失败把原因写给面板(加人失败时口令还没生成,不会丢) */
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    try { await job(); await load(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <AccessUsersPanel
      me={me}
      users={users ?? []}
      loading={users === null && !error}
      error={error}
      rows={rows ?? []}
      newToken={newToken}
      busy={busy}
      onAdd={(n, r) => void run(async () => {
        const out = await backend.accessAddUser(n, r);
        setNewToken({ name: out.user.display_name, role: out.user.role, token: out.token });
      })}
      onRevoke={(id) => void run(() => backend.accessRevokeUser(id).then(() => undefined))}
      onSetRole={(id, r) => void run(() => backend.accessSetRole(id, r).then(() => undefined))}
      onCloseToken={() => setNewToken(null)}
      onRefresh={() => void load()}
      accounts={accounts ?? []}
      accountsLoading={accounts === null && !error}
      onAddAccount={(u, p, r) => void run(() => backend.accessAddAccount(u, p, r).then(() => undefined))}
      onRevokeAccount={(id) => void run(() => backend.accessRevokeAccount(id).then(() => undefined))}
      onUpdateAccount={(id, patch) => void run(() => backend.updateAccount(id, patch).then(() => undefined))}
    />
  );
}

import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { backend, type FuyaoKeyStatus } from "@/lib/backend";

const INPUT = "w-full rounded-lg border border-border bg-background/60 px-3 py-2 text-sm";
const BUTTON = "inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 hover:bg-muted disabled:opacity-50";

/** 「测试连接」的三种结果:接通 / 失败(带原因)/ 还没测 */
export type Probe = { state: "idle" | "running" | "ok" | "failed"; msg: string };

export interface FuyaoKeyCardViewProps {
  st: FuyaoKeyStatus | null;
  editing: boolean;
  draft: string;
  busy: boolean;
  err: string;
  probe: Probe;
  onDraftChange: (v: string) => void;
  onStartEdit: () => void;
  onCancel: () => void;
  onSave: (key: string) => void;
  onClear: () => void;
  onProbe: () => void;
}

/**
 * 纯展示部分:所有状态由 props 进来(SSR 测试渲染第一帧看得到内容)。
 * 页面只看得到打码后的样子;原文只在提交时交给本机服务。
 */
export function FuyaoKeyCardView({ st, editing, draft, busy, err, probe, onDraftChange, onStartEdit, onCancel, onSave, onClear, onProbe }: FuyaoKeyCardViewProps) {
  const showInput = st !== null && (st.source === "none" || editing);
  return (
    <GlassCard>
      <h3 className="mb-1 font-semibold">同花顺金融数据 API（选填）</h3>
      <p className="mb-3 text-xs text-muted-foreground">
        填了 key：涨停池、炸板池、跌停池、连板天梯、涨停统计、异动监控六个端点走同花顺官方数据，涨停原因和交易日历也优先从这里取（失败自动回落现有源）。
        不填照旧：这些端点会明示「缺 key」，原因和日历回落同花顺涨停揭秘 / 深交所日历。
        密钥只存在这台机器的服务端，只发给同花顺（fuyao.aicubes.cn）；页面只看得到打码后的样子。
      </p>
      {err && <p role="alert" className="mb-2 text-xs text-destructive">{err}</p>}
      {st?.source === "env" && !editing && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>
            已由环境变量 HITHINK_FINANCE_API_KEY 指定：<span className="font-mono">{st.masked}</span>
            {!st.valid && <span className="text-destructive">（格式不对，当没设）</span>}
          </span>
          <button disabled={busy} onClick={onStartEdit} className={BUTTON}>在页面里另存一份</button>
        </div>
      )}
      {st?.source === "saved" && !editing && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>
            已填：<span className="font-mono">{st.masked}</span>
            {st.env_also_set && <span className="text-muted-foreground">（环境变量也设着，以页面保存的为准）</span>}
          </span>
          <button disabled={busy} onClick={onStartEdit} className={BUTTON}>修改</button>
          <button disabled={busy} onClick={onClear} className={BUTTON}>
            {busy && <LoaderCircle className="h-3 w-3 animate-spin" />}清除
          </button>
        </div>
      )}
      {showInput && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) onSave(draft); }}>
          <input type="password" className={`${INPUT} min-w-[16rem] flex-1`} value={draft} onChange={(e) => onDraftChange(e.target.value)} disabled={busy}
            placeholder="sk-fuyao-…" aria-label="同花顺金融数据 API 密钥" autoComplete="off" spellCheck={false} maxLength={200} />
          <button type="submit" disabled={busy || !draft.trim()} className={BUTTON}>
            {busy && <LoaderCircle className="h-3 w-3 animate-spin" />}保存
          </button>
          {editing && <button type="button" disabled={busy} onClick={onCancel} className={BUTTON}>取消</button>}
        </form>
      )}
      {st && st.source !== "none" && !editing && (
        <div className="mt-2">
          <button disabled={busy || probe.state === "running"} onClick={onProbe} className={BUTTON}>
            {(busy || probe.state === "running") && <LoaderCircle className="h-3 w-3 animate-spin" />}测试连接
          </button>
          {probe.state === "ok" && <p className="mt-1 text-xs text-success">{probe.msg}</p>}
          {probe.state === "failed" && <p role="alert" className="mt-1 text-xs text-destructive">测试失败：{probe.msg}</p>}
        </div>
      )}
    </GlassCard>
  );
}

/**
 * 设置页「同花顺金融数据 API(选填)」:短线六端点与涨停原因/交易日历降级链的机器级共享密钥。
 * 保存的优先于环境变量(环境变量是部署者兜底,不锁页面);保存成功后自动跑一次「测试连接」。
 * 远程模式下管理员可改、member 由服务端拒 —— 这里不做角色判断,失败原因由服务端带回来显示。
 */
export function FuyaoKeyCard() {
  const [st, setSt] = useState<FuyaoKeyStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<Probe>({ state: "idle", msg: "" });
  useEffect(() => {
    backend.fuyaoKey().then(setSt).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);
  const runProbe = async () => {
    setProbe({ state: "running", msg: "" });
    try {
      const res = await backend.fetch("cn_fuyao_limit_up_statistics", { refresh: true });
      const env = res.envelope;
      if (env.status === "failed") {
        const first = env.errors?.[0];
        const detail = first && typeof first === "object" && typeof (first as { error?: unknown }).error === "string"
          ? (first as { error: string }).error : "取数失败,没有更具体的原因";
        setProbe({ state: "failed", msg: detail });
      } else {
        const date = typeof env.extra?.date === "string" ? env.extra.date : "";
        setProbe({ state: "ok", msg: date ? `涨停统计接通(数据日 ${date})` : "涨停统计接通" });
      }
    } catch (e) {
      setProbe({ state: "failed", msg: e instanceof Error ? e.message : String(e) });
    }
  };
  const save = async (key: string | null) => {
    setBusy(true);
    setErr("");
    setProbe({ state: "idle", msg: "" });
    try {
      const next = await backend.setFuyaoKey(key);
      setSt(next);
      setDraft("");
      setEditing(false);
      // 保存成功就顺手测一次接通;清除不测(没配就是没配,不必报失败)
      if (key !== null && next.source !== "none") await runProbe();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FuyaoKeyCardView
      st={st} editing={editing} draft={draft} busy={busy} err={err} probe={probe}
      onDraftChange={setDraft}
      onStartEdit={() => { setEditing(true); setErr(""); }}
      onCancel={() => { setEditing(false); setDraft(""); setErr(""); }}
      onSave={(k) => void save(k)}
      onClear={() => void save(null)}
      onProbe={() => void runProbe()}
    />
  );
}
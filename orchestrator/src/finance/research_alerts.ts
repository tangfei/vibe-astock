/**
 * 研究证据变化:每天一个定时任务,逐主体比较本机研究运行目录里同一主体最近两次运行的证据
 * (对齐与差分用 Core `alerts.ts` 的事实键:同源同口径,插件声明的观测字段取各次最新观测日)。
 * 🔴 只并列两值 —— 不算变化率、不解读、不写「建议关注」;比较结果照旧写对照文件
 * `<数据目录>/alerts/<市场>_<代码>/<run>.md|.json`(和命令行变化提醒同一处)。
 *
 * - 上次看到的运行记在任务状态里(`lastSeen`),没有新运行的主体不报;
 * - 只有一次运行的主体静默记基线,不打扰;
 * - evidence.json 读不出来写缺口行(主体 + 原因),状态不推进,下一天再试;
 * - 主体超量:正文只列前 SUBJECTS_MAX 个、写剩余条数;每主体字段超量:正文最多 2 条、
 *   剩余写条数;完整清单进弹窗明细(只进收件箱)。
 *
 * 动态导入(schedule.ts 的任务入口):alerts.ts 副作用 import finance/register.ts,
 * 静态互相导入容易在加载顺序上出事。
 */
import fs from "node:fs";
import path from "node:path";

import { InsufficientRunsError, RunEvidenceUnavailable, pickRuns, runAlerts, type AlertDiff, type EvidenceLite } from "../alerts.ts";
import { RUN_ID_RE } from "../config.ts";
import { readJsonIfExists } from "../fsutil.ts";
import type { JobContext, JobResult, NotifyMessage } from "../notify.ts";
import { safePath } from "../service.ts";

/** 收件箱归属与推送冷却用的稳定 id(任务表里的 id 与这里一致) */
export const RESEARCH_ALERTS_JOB = { id: "research_alerts", label: "研究证据变化" } as const;
/** 正文最多列几个主体;其余只写条数,完整清单进弹窗明细 */
export const SUBJECTS_MAX = 8;
/** 每个主体正文最多列几条字段变化 */
const FIELD_LINES_MAX = 2;

const SYMBOL_RE = /^[A-Za-z0-9.\-]{1,12}$/;

interface RunManifest { symbol?: string; market?: string }

/** 运行目录里出现过的主体(按 manifest 的 symbol + market 分组;坏清单、链接目录不算) */
function subjectsOf(runsRoot: string): Map<string, { symbol: string; market: string }> {
  const out = new Map<string, { symbol: string; market: string }>();
  let dirs: string[];
  try { dirs = fs.readdirSync(runsRoot); } catch { return out; }
  for (const d of dirs) {
    if (!RUN_ID_RE.test(d)) continue;
    let st: fs.Stats;
    try { st = fs.lstatSync(path.join(runsRoot, d)); } catch { continue; }
    if (st.isSymbolicLink() || !st.isDirectory()) continue;
    const m = readJsonIfExists<RunManifest>(path.join(runsRoot, d, "manifest.json"));
    const symbol = m?.symbol;
    if (!symbol || !SYMBOL_RE.test(symbol)) continue;
    out.set(`${m?.market ?? ""}_${symbol}`, { symbol, market: m?.market ?? "" });
  }
  return out;
}

const valOf = (e: EvidenceLite | undefined) => (e ? String(e.value).slice(0, 40) : "-");
const periodOf = (d: AlertDiff) => (d.base && d.next && d.base.period !== d.next.period ? `${d.base.period} → ${d.next.period}` : d.period);
const tailOf = (d: AlertDiff) => `${d.unit ? ` ${d.unit}` : ""}${d.currency ? ` ${d.currency}` : ""}`;
const subjectLabel = (symbol: string, market: string) => `${symbol}${market ? `(${market})` : ""}`;

/**
 * 定时任务入口:逐主体比最近两次运行。有变化或有缺口才进收件箱;状态始终推进到各主体最新看到的运行。
 */
export async function researchAlerts(j: JobContext): Promise<JobResult> {
  const runsRoot = safePath(j.ctx, "runs");
  const state = (j.state && typeof j.state === "object" ? j.state : {}) as { lastSeen?: Record<string, string> };
  const lastSeen = { ...(state.lastSeen ?? {}) };
  const subjects = [...subjectsOf(runsRoot).entries()].sort(([a], [b]) => a.localeCompare(b));

  const changed: { symbol: string; market: string; base: string; next: string; diffs: AlertDiff[] }[] = [];
  const gaps: string[] = [];
  let newRuns = 0;
  for (const [key, { symbol, market }] of subjects) {
    const cand = pickRuns(runsRoot, symbol, market || undefined);
    if (!cand.length) continue;
    const latest = cand[cand.length - 1]!;
    const remembered = lastSeen[key];
    if (remembered === latest) continue; // 没有新运行
    newRuns++;
    if (remembered && !cand.includes(remembered)) gaps.push(`${symbol}:上次比到的运行 ${remembered} 找不到了,改比最近两次`);
    const base = remembered && cand.includes(remembered) ? remembered : cand.length >= 2 ? cand[cand.length - 2]! : undefined;
    if (!base) { lastSeen[key] = latest; continue; } // 第一次见:只记基线,不报
    try {
      const r = runAlerts({ symbol, market: market || undefined, base, next: latest, dataRoot: j.ctx.dataRoot });
      lastSeen[key] = r.next;
      if (r.diffs.length) changed.push({ symbol, market, base: r.base, next: r.next, diffs: r.diffs });
    } catch (e) {
      if (e instanceof RunEvidenceUnavailable) gaps.push(`${symbol}:${e.message}`);
      else if (!(e instanceof InsufficientRunsError)) gaps.push(`${symbol}:${(e instanceof Error ? e.message : String(e)).slice(0, 100)}`);
      // 不足两次可比较的运行:静默跳过,不算缺口
    }
  }

  const detailLines: string[] = [];
  const lines: string[] = [];
  const listed = changed.slice(0, SUBJECTS_MAX);
  if (changed.length) lines.push(`${changed.length} 个主体的研究运行有新变化:`);
  for (const c of listed) {
    const n = (kind: AlertDiff["kind"]) => c.diffs.filter((d) => d.kind === kind).length;
    lines.push(`${subjectLabel(c.symbol, c.market)} ${c.base} → ${c.next}:变化 ${n("changed")} · 新增 ${n("added")} · 消失 ${n("removed")}`);
    for (const d of c.diffs.slice(0, FIELD_LINES_MAX)) {
      lines.push(`  ${d.field}(${periodOf(d)}):${valOf(d.base)} → ${valOf(d.next)}${tailOf(d)}`);
      detailLines.push(`${subjectLabel(c.symbol, c.market)} ${d.field}(${periodOf(d)}):${valOf(d.base)} → ${valOf(d.next)}`);
    }
    if (c.diffs.length > FIELD_LINES_MAX) {
      lines.push(`  …还有 ${c.diffs.length - FIELD_LINES_MAX} 条字段变化(弹窗明细可看)`);
      for (const d of c.diffs.slice(FIELD_LINES_MAX)) detailLines.push(`${subjectLabel(c.symbol, c.market)} ${d.field}(${periodOf(d)}):${valOf(d.base)} → ${valOf(d.next)}`);
    }
  }
  for (const c of changed.slice(SUBJECTS_MAX)) {
    for (const d of c.diffs) detailLines.push(`${subjectLabel(c.symbol, c.market)} ${d.field}(${periodOf(d)}):${valOf(d.base)} → ${valOf(d.next)}`);
  }
  if (changed.length > listed.length) lines.push(`另有 ${changed.length - listed.length} 个主体没列出(弹窗明细可看)`);
  for (const g of gaps) lines.push(g);
  lines.push("口径:同一主体最近两次运行的证据按事实键对齐(插件声明的观测字段);只并列两值,不解读、不排序。");

  const messages: NotifyMessage[] = [];
  if (lines.length > 1) {
    const wide = changed.length > listed.length || changed.some((c) => c.diffs.length > FIELD_LINES_MAX);
    messages.push({ title: `研究证据变化 ${j.day}`, lines, ...(wide ? { detail: { title: `研究证据变化(全部 ${changed.length} 个主体)`, lines: detailLines } } : {}), link: "/research", dedupeKey: `research_alerts:${j.day}` });
  }
  const note = !newRuns ? "没有新运行"
    : `${newRuns} 个主体有新运行${changed.length ? `;${changed.length} 个有字段变化` : ";所关注字段没有变化"}${gaps.length ? `;${gaps.length} 个主体没比上` : ""}`;
  return { messages, note, state: { lastSeen } };
}
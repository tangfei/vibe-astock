/**
 * 数据源状态(只读视图 `data_status`):注册表(datasources/registry.json)+ 本机健康报告
 * (.local/health/<时刻>/health_report.json,datasources/health.py 的产物)拼成每端点一张状态卡。
 *
 * 纪律:
 * - **纯读**:不发联网探针、不跑 health.py、不改写报告;多次读取结果一致。
 * - 没报告 / 报告坏 → 端点标「未验证」并进缺口,**不冒充健康**;坏报告记缺口并回退更早的完整报告。
 * - 单样本报告(--only / --layer 跑出来的)样本量与覆盖率写进 sample_note 与缺口:没探到 ≠ 健康。
 * - 凭据 readiness 只看注册表 auth_env 与环境变量**是否设置**(布尔),永不序列化环境对象;
 *   不需要凭据 → true;注册表外的端点 → null(未知)。
 * - 报告里的 error / degraded 是外部文本:reason 只回**脱敏分类**(连不上 / 超时 / 凭据被拒 / 结构无效 …),
 *   不透传 stderr 原文、环境变量值或本机绝对路径;degraded 也只返回固定降级说明。
 * - capability 是展示用的首版映射(daily/quote/calendar/financial/shortline/other),不控制、不改写现有数据路由。
 * - 扫描有界:健康目录最多看 30 份、单份报告上限 8MB;文件路径全部来自本仓库常量与 readdir,不接受浏览器指定。
 */
import fs from "node:fs";
import path from "node:path";
import { loadRegistry, type EndpointDef } from "../registry.ts";
import type { ServiceContext } from "../service.ts";

export const DATA_STATUS_CAPABILITIES = ["daily", "quote", "calendar", "financial", "shortline", "other"] as const;
export type Capability = (typeof DATA_STATUS_CAPABILITIES)[number];
export type ProbeStatus = "ok" | "partial" | "failed" | "timeout" | "crash" | "unverified";

export interface DataStatusItem {
  endpoint: string;
  source: string;
  capability: Capability;
  /** 注册表里声明过;false = 只在健康报告里出现 */
  declared: boolean;
  /** 凭据 readiness(见文件头纪律);null = 未知(注册表外) */
  ready: boolean | null;
  probe_status: ProbeStatus;
  checked_at: string | null;
  /** 数据日期:健康报告不记数据日期时是 null(页面显示「数据日期未知」),不编 */
  data_as_of: string | null;
  latency_ms: number | null;
  degraded: string | null;
  reason: string | null;
}
export interface DataStatusView {
  checked_at: string | null;
  sample_note: string;
  items: DataStatusItem[];
  gaps: string[];
}

/** 健康目录(health.py 写死 REPO/.local/health,这里镜像同一路径);扫描与大小上限 */
const HEALTH_DIR = path.join(".local", "health");
const MAX_REPORT_DIRS = 30;
const MAX_REPORT_BYTES = 8 * 1024 * 1024;
const CAP_ORDER: Capability[] = [...DATA_STATUS_CAPABILITIES];

/** 首版展示映射:cn_shortline_* 前缀优先,其余按注册表 layer 的首段 */
export function capabilityOf(ep: { id: string; layer?: string }): Capability {
  const layer = String(ep.layer ?? "");
  // 注册表中的「1 行情」同时含报价、日线和交易日历,端点语义优先于层号。
  if (ep.id === "fetch_trade_calendar" || ep.id === "macro_calendar") return "calendar";
  if (/kline|daily_batch/.test(ep.id)) return "daily";
  if (ep.id.startsWith("cn_shortline_")) return "shortline";
  if (/^(1|G1)\s/.test(layer)) return "quote";
  if (/^(G2|G3)\s/.test(layer)) return "daily";
  if (/^(4|G4|G5)\s/.test(layer)) return "financial";
  if (/^(8|10)\s/.test(layer)) return "shortline";
  if (/^15\s/.test(layer)) return "calendar";
  return "other";
}

/** 报告 error → 脱敏分类(永不透传原文:stderr / 路径 / key 值都可能藏在里面) */
function sanitizeReason(status: ProbeStatus, raw: string): string | null {
  if (!raw) return null;
  if (status === "timeout" || /timed?\s?out|超过\s*\d+s/i.test(raw)) return "探针超时";
  if (/ssl|certificate|tls/i.test(raw)) return "TLS 证书问题";
  if (/connection|connect|getaddrinfo|resolve|net::|abort/i.test(raw)) return "连不上源";
  if (/401|403|unauthorized|forbidden|\bauth\b|凭据|鉴权/i.test(raw)) return "凭据被拒或缺失";
  if (/429|rate.?limit|限流/i.test(raw)) return "被源限流";
  if (/json|decode|parse|结构无效|信封/i.test(raw)) return "响应结构无效";
  if (status === "crash") return "崩溃(输出不符合信封契约)";
  return "失败(细节见本机健康报告)";
}

/** 凭据 readiness:只看 auth_env 是否声明 + 环境变量是否设置;不读值、不序列化环境对象 */
function credentialReady(ep: EndpointDef | null): boolean | null {
  if (!ep) return null;
  const key = ep.auth_env;
  if (key === undefined) return true; // 不需要凭据
  if (typeof key !== "string" || !key) return null; // 声明坏了 → 未知
  const v = process.env[key];
  return typeof v === "string" && v.trim().length > 0;
}

interface ReportEntry { id: string; status?: unknown; seconds?: unknown; error?: unknown; degraded?: unknown; source?: unknown; data_as_of?: unknown }
interface HealthReport { generated_at: string; tested?: unknown; tally?: unknown; results: ReportEntry[] }

/** 报告结构校验:generated_at 是字符串、results 是对象数组且每条有 id;不满足 = 没读懂 */
function parseReport(text: string): HealthReport | null {
  let d: unknown;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== "object") return null;
  const r = d as Record<string, unknown>;
  if (typeof r.generated_at !== "string" || !r.generated_at) return null;
  if (!Array.isArray(r.results)) return null;
  for (const x of r.results) {
    if (!x || typeof x !== "object" || typeof (x as { id?: unknown }).id !== "string" || !(x as { id: string }).id) return null;
  }
  return { generated_at: r.generated_at, tested: r.tested, tally: r.tally, results: r.results as ReportEntry[] };
}

/** 目录名是 health.py 的 YYYYmmdd-HHMMSS,字典序 = 时间序;倒序扫,第一份读得懂的即用(有界扫描);
 *  最新那份读不懂 → 记缺口(带目录名)再回退更早的,不静默 */
function latestReport(repoRoot: string, gaps: string[]): { name: string; report: HealthReport } | null {
  const root = path.join(repoRoot, HEALTH_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse().slice(0, MAX_REPORT_DIRS);
  } catch { return null; }
  for (const name of names) {
    const p = path.join(root, name, "health_report.json");
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > MAX_REPORT_BYTES) continue;
      const rep = parseReport(fs.readFileSync(p, "utf8"));
      if (rep) return { name, report: rep };
      gaps.push(`健康报告 ${name} 没读懂(结构非法或截断),跳过它回退更早的报告`);
    } catch { /* 这份没报告文件或读不动 → 看下一份更早的 */ }
  }
  return null;
}

/** 报告里出现过的最新状态名;不在枚举里 → crash(报告契约之外的状态不当健康) */
function probeStatusOf(entry: ReportEntry): ProbeStatus {
  const s = entry.status;
  return s === "ok" || s === "partial" || s === "failed" || s === "timeout" || s === "crash" ? s : "crash";
}

function numOr(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function itemOf(ep: EndpointDef | null, entry: ReportEntry | null, report: HealthReport | null): DataStatusItem {
  const status: ProbeStatus = entry ? probeStatusOf(entry) : "unverified";
  const rawErr = entry && typeof entry.error === "string" ? entry.error : "";
  // 降级说明也来自外部源,只能返回固定分类,截断并不能移除凭据或本机路径。
  const degraded = entry && typeof entry.degraded === "string" && entry.degraded
    ? "已使用降级数据(细节见本机健康报告)" : null;
  return {
    endpoint: ep?.id ?? String(entry?.id ?? ""),
    source: (typeof ep?.source === "string" && ep.source) || (entry && typeof entry.source === "string" && entry.source) || "未知",
    capability: ep ? capabilityOf(ep) : "other",
    declared: ep !== null,
    ready: credentialReady(ep),
    probe_status: status,
    checked_at: entry && report ? report.generated_at : null,
    data_as_of: entry && typeof entry.data_as_of === "string" && entry.data_as_of ? entry.data_as_of : null,
    latency_ms: entry ? (numOr(entry.seconds) !== null ? Math.round((numOr(entry.seconds) as number) * 1000) : null) : null,
    degraded,
    reason: entry ? sanitizeReason(status, rawErr) : null,
  };
}

export async function dataStatus(ctx: ServiceContext): Promise<DataStatusView> {
  const gaps: string[] = [];
  let reg: EndpointDef[] | null = null;
  try {
    const r = loadRegistry(ctx.repoRoot);
    reg = r ? r.endpoints : null;
  } catch {
    gaps.push("datasources/registry.json 结构非法:声明端点列不出来(校验细节跑 node 或 python datasources/gen_catalog.py 看)");
  }
  if (reg === null && !gaps.length) gaps.push("datasources/registry.json 缺失:声明端点列不出来");

  const got = latestReport(ctx.repoRoot, gaps);
  if (!got) {
    if (!fs.existsSync(path.join(ctx.repoRoot, HEALTH_DIR))) gaps.push("还没跑过 datasources/health.py(.local/health 不存在):所有端点都是未验证");
    else gaps.push("health 目录下没有读得懂的完整报告:所有端点都是未验证");
  }

  const byId = new Map<string, ReportEntry>();
  if (got) for (const e of got.report.results) if (!byId.has(e.id)) byId.set(e.id, e);

  const declared = reg ?? [];
  const items: DataStatusItem[] = [];
  const seen = new Set<string>();
  for (const ep of declared) {
    if (seen.has(ep.id)) continue;
    seen.add(ep.id);
    items.push(itemOf(ep, byId.get(ep.id) ?? null, got?.report ?? null));
  }
  for (const e of got?.report.results ?? []) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    items.push(itemOf(null, e, got?.report ?? null));
  }
  items.sort((a, b) => CAP_ORDER.indexOf(a.capability) - CAP_ORDER.indexOf(b.capability) || a.endpoint.localeCompare(b.endpoint));

  const enabledTotal = declared.filter((e) => e.enabled !== false).length || items.length;
  const tested = got ? (numOr(got.report.tested) ?? got.report.results.length) : 0;
  const tally = got && got.report.tally && typeof got.report.tally === "object"
    ? Object.entries(got.report.tally as Record<string, unknown>).filter(([, n]) => numOr(n) !== null).map(([k, n]) => `${k} ${n}`).join("、")
    : "";
  const partial = got !== null && tested < enabledTotal;
  const sample_note = got
    ? `最新报告 ${got.report.generated_at} · 探过 ${tested} / ${enabledTotal} 个端点${tally ? ` · ${tally}` : ""}${partial ? " · 部分覆盖" : ""}`
    : `还没有健康报告 · 探过 0 / ${enabledTotal} 个端点`;
  if (partial) gaps.push(`这份报告只探了 ${tested} / ${enabledTotal} 个启用端点(可能是 --only / --layer 的部分跑):没探到 ≠ 健康`);
  return { checked_at: got?.report.generated_at ?? null, sample_note, items, gaps };
}

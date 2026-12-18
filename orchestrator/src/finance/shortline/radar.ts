/**
 * 盘中异动雷达:挂在定时任务节拍上的后台盯盘轮询 —— 盯盘页没开着的时候,雷达用同一条轮询路径
 * (与页面轮询共享判断状态,开几个窗口都只算一份、不会重复报),发现新异动放进收件箱;
 * 投递走 Core 的 `deliverFromBeat` —— 和定时任务同一条收件箱 / 推送管道(收件箱必写,推送按
 * 静默时段 / 24 小时去重 / 推送冷却过滤)。
 *
 * 🔴 只报事实:列异动时刻、股票、种类和读数 —— 不点评、不写「建议关注」、不打分、不排序重要性。
 * - 只在连续竞价(上午 / 下午)、交易日且门开着时轮询;窗口外、门关或节流内不联网,下一拍再试。
 * - 节流 120 秒:不小于急拉的最短比较跨度(60 秒)、帧距又留在 3 分钟窗口内,判断口径与盯盘页
 *   完全一致(watch.ts 的规则原样复用,雷达不加新规则)。
 * - 🔴 隐私:消息正文(lines,进推送)只列公开名单(梯队 / 成交额前十 / 大票)的异动;
 *   持仓 / 自选名单推导出的异动只进收件箱弹窗明细(detail,不进推送),正文只写一条计数说明 ——
 *   名单归属不进推送。
 * - 状态在 `<数据目录>/shortline/radar/seen.json`:day(跨日重置)+ keys(已报的 ts|代码|种类)+
 *   last_poll(节流);坏文件当没见过,当天异动重报一轮。
 */
import path from "node:path";

import { readJsonIfExists, writeJson } from "../../fsutil.ts";
import { deliverFromBeat, localClock, type GateResult, type NotifyMessage } from "../../notify.ts";
import { type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ } from "../schedule.ts";
import { ALERTS_KEEP, COOLDOWN_MS, SURGE_PCT, SURGE_WINDOW_MS, continuous, phaseOf, shortlineWatchAct, type Alert, type PollDeps } from "./watch.ts";

/** 收件箱归属与推送冷却用的稳定 id */
export const RADAR_JOB = { id: "intraday_radar", label: "盘中异动雷达" } as const;
export const RADAR_DIR_REL = path.join("shortline", "radar");
/** 两轮雷达轮询之间的最小间隔 */
export const RADAR_POLL_MS = 120_000;
/** 正文最多列几条异动;其余只写条数,完整清单进弹窗明细 */
const RADAR_LINES_MAX = 10;
/** 名单标签里属于私人台账的两种(出现就不进正文) */
const PRIVATE_TAGS = new Set(["持仓", "自选"]);

export interface RadarBeatCtx { ctx: ServiceContext; day: string; hm: string; now: Date; signal: AbortSignal; gate: () => Promise<GateResult> }
export interface RadarDeps {
  /** 轮询注入(测试给假信封;线上走 shortlineWatchAct 的默认取数) */
  fetch?: PollDeps["fetch"];
  clock?: () => Date;
  deliver?: (messages: NotifyMessage[], now: Date, hm: string) => Promise<string>;
}

interface SeenState { day?: string; last_poll?: string; keys?: string[] }
const alertKey = (a: Alert) => `${a.ts}|${a.code}|${a.kind}`;
const publicTagsOf = (a: Alert) => a.sources.filter((s) => !PRIVATE_TAGS.has(s));
const head = (a: Alert) => `${a.ts.slice(0, 5)} ${a.name}(${a.code}) ${a.kind} · ${a.msg}`;

/**
 * 新异动 → 一条收件箱消息:正文只列公开名单的异动(推送走外部通道,名单归属不进推送),
 * 弹窗明细是全量(只进收件箱)。调用方按最新在前传(盯盘状态里就是新在前)。
 */
export function radarMessage(day: string, hm: string, alerts: Alert[], gaps: string[] = []): NotifyMessage {
  const sorted = [...alerts].sort((a, b) => b.ts.localeCompare(a.ts));
  const pub = sorted.filter((a) => publicTagsOf(a).length > 0);
  const priv = sorted.length - pub.length;
  const shown = pub.slice(0, RADAR_LINES_MAX);
  const truncated = pub.length > shown.length;
  const lines: string[] = [`新增 ${sorted.length} 条盘中异动(按时间排,最新在前):`];
  for (const a of shown) lines.push(`${head(a)} · 名单:${publicTagsOf(a).join("、")}`);
  if (truncated) lines.push(`另有 ${pub.length - shown.length} 条没列出(收件箱弹窗或盯盘页可查)`);
  if (priv > 0) lines.push(`另有 ${priv} 条在你的名单(持仓 / 自选)里,名单归属不进推送,弹窗明细可看`);
  let detail: NotifyMessage["detail"];
  if (truncated || priv > 0) {
    detail = { title: `盘中异动(全部 ${sorted.length} 条)`, lines: sorted.map((a) => `${head(a)} · 名单:${a.sources.join("、") || "(无)"}`) };
  }
  for (const g of gaps) lines.push(g);
  lines.push(`口径:腾讯实时行情;${SURGE_WINDOW_MS / 60_000} 分钟内涨跌 ≥${SURGE_PCT}% 报急拉急跌,触涨停价报封板、离开涨停价报开板,同一只同一类 ${COOLDOWN_MS / 60_000} 分钟内不重复;完整异动流在盯盘页。`);
  return { title: `盘中异动雷达 ${day} ${hm}`, lines, ...(detail ? { detail } : {}), link: "/watch", dedupeKey: `radar:${day}:${hm}` };
}

/**
 * 定时任务每一拍调一次:连续竞价里、节流过了、门开着才轮询;轮完和已报的键比,新增的进收件箱。
 * 返回一句话进节拍报告;窗口外、节流内、门关、没有新增时返回空(不联网 / 不打扰)。
 */
export async function radarBeat(b: RadarBeatCtx, deps: RadarDeps = {}): Promise<string | void> {
  const clock = deps.clock ?? (() => b.now);
  const now = clock();
  const { day, hm } = localClock(now, SCHEDULE_TZ);
  if (!continuous(phaseOf(now))) return; // 只有连续竞价才判异动;竞价 / 午休 / 收盘后不轮询
  const file = path.join(b.ctx.dataRoot, RADAR_DIR_REL, "seen.json");
  const prev = readJsonIfExists<SeenState>(file) ?? {};
  const last = Date.parse(prev.last_poll ?? "");
  if (Number.isFinite(last) && now.getTime() - last < RADAR_POLL_MS) return;
  const gate = await b.gate();
  if (gate.status !== "open") return; // 门关不联网、不推进节流,下一拍再试

  let view;
  try {
    view = await shortlineWatchAct(b.ctx, { action: "poll" }, b.signal, { fetch: deps.fetch, clock });
  } catch (e) {
    if (b.signal.aborted) throw e;
    return `异动雷达:${e instanceof Error ? e.message : String(e)}`.slice(0, 120);
  }
  const gap = view.notes.find((n) => n.startsWith("行情这一轮分")) ?? null;
  const sameDay = prev.day === day;
  const known = sameDay ? new Set(prev.keys ?? []) : new Set<string>();
  const fresh = view.alerts.filter((a) => !known.has(alertKey(a)));
  // 有没有新增都写状态:节流照常推进(行情没取到下一拍再试);键滚动截断,跨日重置
  const keys = [...fresh.map(alertKey), ...(sameDay ? prev.keys ?? [] : [])].slice(0, ALERTS_KEEP);
  writeJson(file, { day, last_poll: now.toISOString(), keys });
  if (!fresh.length) return gap ? `异动雷达 ${hm}:没有新增;${gap}` : undefined;
  const deliver = deps.deliver ?? ((messages, at, h) => deliverFromBeat(b.ctx, RADAR_JOB, messages, at, h));
  const pushNote = await deliver([radarMessage(day, hm, fresh, gap ? [gap] : [])], now, hm);
  return `异动雷达 ${hm}:新增 ${fresh.length} 条${gap ? `;${gap}` : ""}(${pushNote})`;
}
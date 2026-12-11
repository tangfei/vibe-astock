/**
 * 突发新闻监测(7x24 快讯轮询):交易时段里每 10 分钟取一次财联社电报和东财 7x24 的最新一屏,
 * 按「来源 + 时间|标题」和见过的条目去重,新增的放进收件箱;投递走 Core 的 `deliverFromBeat` ——
 * 和定时任务同一条收件箱 / 推送管道(收件箱必写,推送按静默时段 / 24 小时去重 / 推送冷却过滤)。
 *
 * 🔴 只报事实:列时间、来源、标题,别的都不说 —— 不点评、不写「建议关注」、不按重要性排序、不打分。
 * - 只在 09:15–15:05 窗口内、交易日轮询:门关(休市)或日历取不到时不联网、不推进节流,下一拍再试。
 *   周一第一轮会把隔夜和假期的快讯一起接住:每源取最新 50 条,新增超过 10 条只列前 10、写剩余条数。
 * - 单源失败:消息里写缺口行(来源 + 原因),不挡另一个源;两源都失败:不进收件箱,节拍报告里写原因。
 * - 标题或时间戳残缺的条目直接不列 —— 不猜它是什么。
 * - 状态在 `<数据目录>/shortline/news/seen.json`:last_poll(节流)+ seen(见过的键,滚动上限)。
 */
import path from "node:path";

import { readJsonIfExists, writeJson } from "../../fsutil.ts";
import { deliverFromBeat, localClock, type GateResult, type NotifyDetail, type NotifyMessage } from "../../notify.ts";
import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote, pool } from "../schedule.ts";

/** 轮询窗口(北京时间,含两端):开盘集合竞价起,到收盘后头几分钟收尾 */
const WINDOW_START = "09:15";
const WINDOW_END = "15:05";
/** 两轮轮询之间的最小间隔(分钟) */
export const NEWS_POLL_MIN = 10;
/** 每源取最新一屏:与取数层默认一致 */
const NEWS_PAGE_SIZE = 50;
/** 一条消息最多列几条;其余只写条数,不静默吞掉 */
const NEWS_LINES_MAX = 10;
/** 单条标题行长度上限 */
const NEWS_TITLE_MAX = 70;
/** seen 滚动上限:约六轮屏量,旧键自然挤出去 */
const NEWS_SEEN_CAP = 600;
export const NEWS_DIR_REL = path.join("shortline", "news");
/** 收件箱归属与推送冷却用的稳定 id */
export const NEWS_JOB = { id: "news_watch", label: "快讯监测" } as const;

const NEWS_SOURCES = [
  { endpoint: "cls_telegraph", label: "财联社" },
  { endpoint: "em_global_news", label: "东财7x24" },
] as const;

interface SeenState { last_poll?: string; seen?: string[] }
interface SourceRef { endpoint: string; label: string }
export interface NewsItem { uid: string; ts: string; hm: string; title: string; source: string }
export interface NewsGap { source: string; note: string }

export interface NewsBeatCtx { ctx: ServiceContext; day: string; hm: string; now: Date; signal: AbortSignal; gate: () => Promise<GateResult> }
export interface NewsDeps {
  /** 取数注入(测试给假信封;线上走 fetchEndpoint,强制 fresh —— 轮询拿快照就等于没轮询) */
  fetch?: (ctx: ServiceContext, endpoint: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<{ envelope: unknown }>;
  clock?: () => Date;
  deliver?: (messages: NotifyMessage[], now: Date, hm: string) => Promise<string>;
}

/** 这个时刻在不在轮询窗口里 */
export function inNewsWindow(hm: string): boolean {
  return /^\d{2}:\d{2}$/.test(hm) && hm >= WINDOW_START && hm <= WINDOW_END;
}

/** record_key = "YYYY-MM-DD HH:MM:SS|标题前60字"(取数层新闻 mappers 同形);时间戳坏了只认日期,时分留空 */
export function tsOf(key: string): { ts: string; hm: string } {
  const head = key.slice(0, 19);
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(head);
  return m ? { ts: head, hm: m[2]! } : { ts: head.slice(0, 10), hm: "" };
}

/** 信封 → 快讯条目:只要 market_news_title 且 record_key / 标题都在的;别的证据不碰 */
export function newsItemsOf(env: unknown, src: SourceRef): NewsItem[] {
  const evidence = env && typeof env === "object" && Array.isArray((env as { evidence?: unknown }).evidence) ? (env as { evidence: unknown[] }).evidence : [];
  const out: NewsItem[] = [];
  for (const e of evidence) {
    if (!e || typeof e !== "object") continue;
    const x = e as { field?: unknown; value?: unknown; record_key?: unknown };
    if (x.field !== "market_news_title" || typeof x.record_key !== "string" || !x.record_key || typeof x.value !== "string" || !x.value.trim()) continue;
    const { ts, hm } = tsOf(x.record_key);
    out.push({ uid: `${src.endpoint}|${x.record_key}`, ts, hm, title: x.value.trim().replace(/\s+/g, " "), source: src.label });
  }
  return out;
}

/** 一条快讯一行:HH:MM 来源 · 标题(过长截断)—— 正文和弹窗明细用同一个写法 */
function newsLine(it: NewsItem): string {
  return `${it.hm || it.ts.slice(5, 10)} ${it.source} · ${it.title.length > NEWS_TITLE_MAX ? `${it.title.slice(0, NEWS_TITLE_MAX)}…` : it.title}`;
}

/** 新增快讯 → 一条收件箱消息:按快讯时间倒序;批内同标题只留第一条;单源缺口写成缺口行。
 *  超过 NEWS_LINES_MAX 条时正文只列前几条、写剩余条数,完整清单放进 detail(收件箱弹窗看全)。
 *  「打开」直达资讯雷达的全市场快讯页 —— 滚动全文在那里,不在收件箱里。 */
export function newsWatchMessage(day: string, hm: string, items: NewsItem[], gaps: NewsGap[]): NotifyMessage {
  const seenTitle = new Set<string>();
  const listed: NewsItem[] = [];
  for (const it of [...items].sort((a, b) => b.ts.localeCompare(a.ts) || a.uid.localeCompare(b.uid))) {
    const t = it.title.replace(/\s+/g, "").slice(0, 40);
    if (seenTitle.has(t)) continue;
    seenTitle.add(t);
    listed.push(it);
  }
  const lines: string[] = [];
  let detail: NotifyDetail | null = null;
  if (listed.length) {
    lines.push(`新增 ${listed.length} 条(按快讯时间排,最新在前):`);
    for (const it of listed.slice(0, NEWS_LINES_MAX)) lines.push(newsLine(it));
    if (listed.length > NEWS_LINES_MAX) {
      lines.push(`另有 ${listed.length - NEWS_LINES_MAX} 条没列出(弹窗或资讯雷达页可查)`);
      detail = { title: `新增快讯(全部 ${listed.length} 条)`, lines: listed.map(newsLine) };
    }
  }
  for (const g of gaps) lines.push(`${g.source}没取到:${g.note}`);
  lines.push("口径:财联社电报与东财 7x24 各取最新一屏(每源 50 条);只列事实,滚动全文在「资讯雷达 → 全市场快讯」。");
  return { title: `快讯监测 ${day} ${hm}`, lines, ...(detail ? { detail } : {}), link: "/intel/telegraph", dedupeKey: `news_watch:${day}:${hm}` };
}

const defaultFetch: NonNullable<NewsDeps["fetch"]> = async (ctx, endpoint, args, signal) =>
  fetchEndpoint(ctx, { endpoint, args, consistency: { mode: "fresh" }, signal });

interface SourceResult { label: string; items: NewsItem[]; gap: string }

/** 两个源各取一屏;单源失败写成缺口,不挡另一个;整拍被取消就抛出去 */
async function pollSources(b: NewsBeatCtx, fetch: NonNullable<NewsDeps["fetch"]>): Promise<SourceResult[]> {
  return pool([...NEWS_SOURCES], NEWS_SOURCES.length, async (s) => {
    try {
      const r = await fetch(b.ctx, s.endpoint, { page_size: NEWS_PAGE_SIZE }, b.signal);
      const env = r.envelope;
      if (env && typeof env === "object" && (env as { status?: unknown }).status === "failed") return { label: s.label, items: [], gap: failedNote(env) || "没取到" };
      return { label: s.label, items: newsItemsOf(env, s), gap: "" };
    } catch (e) {
      if (b.signal.aborted) throw e;
      return { label: s.label, items: [], gap: (e instanceof Error ? e.message : String(e)).slice(0, 80) };
    }
  });
}

/**
 * 定时任务每一拍调一次:到了轮询窗口、节流过了、门开着才取数;取完更新 seen 与 last_poll。
 * 返回一句话进节拍报告;窗口外、节流内、门关时返回空(不联网)。
 */
export async function newsBeat(b: NewsBeatCtx, deps: NewsDeps = {}): Promise<string | void> {
  const clock = deps.clock ?? (() => b.now);
  const now = clock();
  const { day, hm } = localClock(now, SCHEDULE_TZ);
  if (!inNewsWindow(hm)) return;
  const file = path.join(b.ctx.dataRoot, NEWS_DIR_REL, "seen.json");
  const prev = readJsonIfExists<SeenState>(file) ?? {};
  const last = Date.parse(prev.last_poll ?? "");
  if (Number.isFinite(last) && now.getTime() - last < NEWS_POLL_MIN * 60_000) return;
  const gate = await b.gate();
  if (gate.status !== "open") return;

  const results = await pollSources(b, deps.fetch ?? defaultFetch);
  const known = new Set(prev.seen ?? []);
  const fresh: NewsItem[] = [];
  const gaps: NewsGap[] = [];
  for (const r of results) {
    if (r.gap) gaps.push({ source: r.label, note: r.gap });
    for (const it of r.items) if (!known.has(it.uid)) fresh.push(it);
  }
  // 取没取到条目都写状态:节流照常推进(单源失败 10 分钟后再试);seen 只增不减、滚动截断
  const seenAll = [...new Set([...results.flatMap((r) => r.items.map((x) => x.uid)), ...(prev.seen ?? [])])].slice(0, NEWS_SEEN_CAP);
  writeJson(file, { last_poll: now.toISOString(), seen: seenAll } satisfies SeenState);

  const gapNote = gaps.length ? `缺口:${gaps.map((g) => `${g.source} ${g.note}`).join(";")}` : "";
  if (!fresh.length) return `快讯轮询 ${hm}:没有新增${gapNote ? `;${gapNote}` : ""}`;
  const deliver = deps.deliver ?? ((messages, at, h) => deliverFromBeat(b.ctx, NEWS_JOB, messages, at, h));
  const note = await deliver([newsWatchMessage(day, hm, fresh, gaps)], now, hm);
  return `快讯轮询 ${hm}:新增 ${fresh.length} 条${gapNote ? `;${gapNote}` : ""}(${note})`;
}
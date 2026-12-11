// 突发新闻监测:轮询窗口 / 节流 / 门判定;标题或键残缺的条目不列;批内同标题留一条;
// 单源失败写缺口不挡另一个源;两源失败不进收件箱;seen 滚动上限;坏 seen 当没见过重新报。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { localClock, notifyOverview, type GateResult } from "../src/notify.ts";
import { SCHEDULE_TZ } from "../src/finance/schedule.ts";
import {
  NEWS_DIR_REL, inNewsWindow, newsBeat, newsItemsOf, newsWatchMessage, tsOf, type NewsDeps,
} from "../src/finance/shortline/news_watch.ts";
import type { ServiceContext } from "../src/service.ts";

const sh = (s: string) => new Date(`${s}:00+08:00`);
function tmpCtx(): ServiceContext {
  return { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-news-")), python: "python3", node: process.execPath };
}
const clean = (ctx: ServiceContext) => fs.rmSync(ctx.dataRoot, { recursive: true, force: true });

function beatAt(ctx: ServiceContext, when: Date, gate: GateResult = { status: "open" }) {
  const { day, hm } = localClock(when, SCHEDULE_TZ);
  return { ctx, day, hm, now: when, signal: new AbortController().signal, gate: async () => gate };
}

type EnvMap = Record<string, unknown | Error>;
function fakeFetch(envs: EnvMap, calls: string[] = []) {
  return async (_ctx: ServiceContext, endpoint: string) => {
    calls.push(endpoint);
    const e = envs[endpoint];
    if (e instanceof Error) throw e;
    if (e === undefined) return { envelope: { status: "failed", reason: "没配的端点", evidence: [] } };
    return { envelope: e };
  };
}

/** 取数层新闻 mappers 的信封形状:field=market_news_title,record_key=「时间|标题前60字」 */
const newsEnv = (list: { t: string; title: string }[]) => ({
  status: "ok",
  evidence: list.map((r) => ({ field: "market_news_title", value: r.title, period: r.t.slice(0, 10), record_key: `${r.t}|${r.title.slice(0, 60)}` })),
});
const CLS = newsEnv([
  { t: "2026-12-10 09:41:05", title: "央行开展 3000 亿元 MLF 操作" },
  { t: "2026-12-10 09:52:30", title: "某公司签订重大合同" },
]);
const EM = newsEnv([
  { t: "2026-12-10 09:47:00", title: "两部门发声:活跃资本市场" },
]);
const seenPath = (ctx: ServiceContext) => path.join(ctx.dataRoot, NEWS_DIR_REL, "seen.json");
const readSeen = (ctx: ServiceContext) => JSON.parse(fs.readFileSync(seenPath(ctx), "utf8")) as { last_poll: string; seen: string[] };

test("解析:时间戳空格 / T 分隔都认;窗口 09:15–15:05 含两端;残缺条目不列", () => {
  assert.deepEqual(tsOf("2026-12-10 10:32:05|标题前60"), { ts: "2026-12-10 10:32:05", hm: "10:32" });
  assert.deepEqual(tsOf("2026-12-10T10:32:05|标题"), { ts: "2026-12-10T10:32:05", hm: "10:32" });
  assert.equal(inNewsWindow("09:14"), false);
  assert.equal(inNewsWindow("09:15"), true);
  assert.equal(inNewsWindow("12:30"), true);
  assert.equal(inNewsWindow("15:05"), true);
  assert.equal(inNewsWindow("15:06"), false);
  assert.equal(inNewsWindow(""), false);

  const items = newsItemsOf({ status: "ok", evidence: [
    { field: "market_news_title", value: " 央行 开展\n操作 ", record_key: "2026-12-10 09:41:05|央行开展操作" },
    { field: "market_news_title", value: "   ", record_key: "2026-12-10 09:42:00|x" },
    { field: "live_count", value: 3 },
    { field: "market_news_title", value: "没键的" },
  ] }, { endpoint: "cls_telegraph", label: "财联社" });
  assert.equal(items.length, 1, "空标题、没 record_key、别的字段都不列");
  assert.equal(items[0]!.uid, "cls_telegraph|2026-12-10 09:41:05|央行开展操作");
  assert.equal(items[0]!.hm, "09:41");
  assert.equal(items[0]!.title, "央行 开展 操作", "标题里的换行折成空格");
  assert.equal(items[0]!.source, "财联社");
  assert.deepEqual(newsItemsOf({ status: "failed", reason: "x" }, { endpoint: "cls_telegraph", label: "财联社" }), []);
});

test("消息:按快讯时间倒序;批内同标题留一条;超 10 条写剩余条数;缺口写行", () => {
  const mk = (uid: string, ts: string, title: string, source = "财联社") => ({ uid, ts, hm: ts.slice(11, 16), title, source });
  const m = newsWatchMessage("2026-12-10", "10:00", [
    mk("a", "2026-12-10 09:20:00", "早盘第一条"),
    mk("b", "2026-12-10 09:40:00", "盘中第二条"),
    mk("c", "2026-12-10 09:30:00", "中间第三条"),
    mk("d", "2026-12-10 09:40:00", "盘中第二条", "东财7x24"),
  ], [{ source: "东财7x24", note: "超时" }]);
  assert.equal(m.title, "快讯监测 2026-12-10 10:00");
  assert.equal(m.link, "/intel/telegraph", "「打开」直达资讯雷达的全市场快讯页");
  assert.equal(m.detail, undefined, "3 条没截断,不带弹窗明细");
  assert.equal(m.dedupeKey, "news_watch:2026-12-10:10:00");
  assert.match(m.lines[0]!, /新增 3 条/);
  assert.match(m.lines[1]!, /^09:40 财联社 · 盘中第二条$/, "最新在前,同标题只留第一条");
  assert.ok(m.lines.some((l) => l === "东财7x24没取到:超时"));
  assert.ok(m.lines.some((l) => l.includes("口径:")), "口径行在");

  const many = Array.from({ length: 12 }, (_, i) => mk(`k${i}`, `2026-12-10 09:${String(i).padStart(2, "0")}:00`, `标题${i}`));
  const m2 = newsWatchMessage("2026-12-10", "10:00", many, []);
  assert.match(m2.lines[0]!, /新增 12 条/);
  assert.equal(m2.lines.filter((l) => /^09:\d\d 财联社 · 标题/.test(l)).length, 10);
  assert.ok(m2.lines.some((l) => l.includes("另有 2 条没列出(弹窗或资讯雷达页可查)")), "剩下的写条数并指路,不静默吞掉");
  assert.equal(m2.detail?.title, "新增快讯(全部 12 条)");
  assert.equal(m2.detail?.lines.length, 12, "弹窗明细是完整清单");
  assert.equal(m2.detail?.lines[0], m2.lines[1], "正文列出的那批是明细的前缀,顺序一致");
});

test("节拍:窗口外、节流内不联网;门关不联网也不推进节流", async () => {
  const ctx = tmpCtx();
  try {
    const calls: string[] = [];
    const deps: NewsDeps = { fetch: fakeFetch({ cls_telegraph: CLS, em_global_news: EM }, calls) };
    assert.equal(await newsBeat(beatAt(ctx, sh("2026-12-10 08:00")), deps), undefined);
    assert.equal(await newsBeat(beatAt(ctx, sh("2026-12-10 16:00")), deps), undefined);
    assert.equal(calls.length, 0, "窗口外不打上游");

    const note3 = await newsBeat(beatAt(ctx, sh("2026-12-10 10:30")), deps);
    assert.deepEqual([...calls].sort(), ["cls_telegraph", "em_global_news"]);
    assert.match(note3 ?? "", /新增 3 条/);
    calls.length = 0;

    assert.equal(await newsBeat(beatAt(ctx, sh("2026-12-10 10:35")), deps), undefined, "10 分钟内不取");
    assert.equal(calls.length, 0);
    const note4 = await newsBeat(beatAt(ctx, sh("2026-12-10 10:41")), deps);
    assert.equal(calls.length, 2);
    assert.match(note4 ?? "", /没有新增/, "同样的条目第二轮不报");

    const closed = beatAt(ctx, sh("2026-12-10 10:52"), { status: "closed", reason: "今天 A 股休市" });
    assert.equal(await newsBeat(closed, { fetch: fakeFetch({}, calls) }), undefined, "门关不联网");
    calls.length = 0;
    await newsBeat(beatAt(ctx, sh("2026-12-10 10:53")), deps);
    assert.equal(calls.length, 2, "门关那拍没推进节流");
  } finally { clean(ctx); }
});

test("投递:新增进收件箱(标题、来源、口径、链接);seen 记 uid 与 last_poll;单源失败写缺口;两源失败不进箱", async () => {
  const ctx = tmpCtx();
  try {
    const deps: NewsDeps = { fetch: fakeFetch({ cls_telegraph: CLS, em_global_news: EM }) };
    await newsBeat(beatAt(ctx, sh("2026-12-10 10:30")), deps);
    let box = notifyOverview(ctx, { def: null }).inbox.items;
    assert.equal(box.length, 1);
    assert.equal(box[0]!.title, "快讯监测 2026-12-10 10:30");
    assert.equal(box[0]!.job, "news_watch");
    assert.equal(box[0]!.link, "/intel/telegraph");
    const body = box[0]!.lines.join("\n");
    assert.match(body, /新增 3 条/);
    assert.match(body, /09:41 财联社 · 央行开展 3000 亿元 MLF 操作/);
    assert.match(body, /09:47 东财7x24 · 两部门发声:活跃资本市场/);
    assert.match(body, /口径:/);

    const seen = readSeen(ctx);
    assert.equal(seen.seen.length, 3);
    assert.ok(seen.seen.includes("cls_telegraph|2026-12-10 09:41:05|央行开展 3000 亿元 MLF 操作"));
    assert.ok(Date.parse(seen.last_poll));

    // 单源失败:财联社抛错,东财有新条目 → 缺口行 + 东财新增照进
    const EM2 = newsEnv([
      { t: "2026-12-10 09:47:00", title: "两部门发声:活跃资本市场" },
      { t: "2026-12-10 09:58:00", title: "国务院常务会议:研究若干措施" },
    ]);
    const note = await newsBeat(beatAt(ctx, sh("2026-12-10 10:52")), { fetch: fakeFetch({ cls_telegraph: new Error("connect timeout"), em_global_news: EM2 }) });
    assert.match(note ?? "", /新增 1 条/);
    assert.match(note ?? "", /缺口:财联社 connect timeout/);
    box = notifyOverview(ctx, { def: null }).inbox.items;
    assert.equal(box.length, 2);
    assert.match(box[0]!.lines.join("\n"), /财联社没取到:connect timeout/);
    assert.match(box[0]!.lines.join("\n"), /09:58 东财7x24 · 国务院常务会议/);

    // 两源都失败:不进收件箱,节拍报告写原因
    const both = await newsBeat(beatAt(ctx, sh("2026-12-10 11:03")), { fetch: fakeFetch({ cls_telegraph: new Error("连不上"), em_global_news: new Error("超时") }) });
    assert.match(both ?? "", /没有新增;缺口:财联社 连不上;东财7x24 超时/);
    assert.equal(notifyOverview(ctx, { def: null }).inbox.total, 2, "两源都失败不打扰收件箱");
  } finally { clean(ctx); }
});

test("seen 滚动上限 600;坏 seen.json 当没有状态,重新轮询重新报", async () => {
  const ctx = tmpCtx();
  try {
    fs.mkdirSync(path.join(ctx.dataRoot, NEWS_DIR_REL), { recursive: true });
    fs.writeFileSync(seenPath(ctx), JSON.stringify({
      last_poll: sh("2026-12-10 09:00").toISOString(),
      seen: Array.from({ length: 650 }, (_, i) => `cls_telegraph|old${i}`),
    }));
    const deps: NewsDeps = { fetch: fakeFetch({ cls_telegraph: CLS, em_global_news: EM }) };
    await newsBeat(beatAt(ctx, sh("2026-12-10 10:30")), deps);
    const st = readSeen(ctx);
    assert.equal(st.seen.length, 600, "滚动截断到上限");
    assert.ok(st.seen[0]!.startsWith("cls_telegraph|2026-12-10 09:41:05"), "新键在前,旧的挤出去");

    fs.writeFileSync(seenPath(ctx), "不是 json");
    const calls: string[] = [];
    const note = await newsBeat(beatAt(ctx, sh("2026-12-10 10:41")), { fetch: fakeFetch({ cls_telegraph: CLS, em_global_news: EM }, calls) });
    assert.equal(calls.length, 2, "坏 seen 不挡轮询");
    assert.match(note ?? "", /新增 3 条/, "坏 seen 当没见过,重新报一轮");
  } finally { clean(ctx); }
});
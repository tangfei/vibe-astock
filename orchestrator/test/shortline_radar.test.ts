// 盘中异动雷达(A1):挂在定时任务节拍上的后台盯盘轮询 —— 连续竞价且门开着才取,120 秒节流;
// 新异动进收件箱:正文(lines,进推送)只列公开名单的异动,持仓 / 自选名单归属不进推送,
// 完整清单(含名单归属)只进收件箱弹窗明细(detail);没有新增不打扰;行情批失败写节拍报告缺口;跨日 seen 重置。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { localClock, notifyOverview, type GateResult } from "../src/notify.ts";
import { SCHEDULE_TZ } from "../src/finance/schedule.ts";
import { RADAR_DIR_REL, RADAR_JOB, RADAR_POLL_MS, radarBeat, radarMessage } from "../src/finance/shortline/radar.ts";
import { resetWatchState, type Alert } from "../src/finance/shortline/watch.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";

const DAY = "2026-10-12"; // 周一
const sh = (hms: string, day = DAY) => new Date(`${day}T${hms.length === 5 ? `${hms}:00` : hms}+08:00`);
const signal = new AbortController().signal;

function tmpCtx(): ServiceContext {
  return { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-radar-")), python: "python3", node: process.execPath };
}
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetWatchState(); };

function beatAt(ctx: ServiceContext, when: Date, gate: GateResult = { status: "open" }) {
  const { day, hm } = localClock(when, SCHEDULE_TZ);
  return { ctx, day, hm, now: when, signal, gate: async () => gate };
}

// ---- 假取数世界(与 shortline_watch.test.ts 同形)----
const key = (c: string) => `${/^6/.test(c) ? "sh" : "sz"}${c}`;
type Q = { price: number; pct?: number; limit_up?: number; time?: string; name?: string };
const quoteEnv = (rows: Record<string, Q>) => ({
  status: "ok",
  evidence: Object.entries(rows).flatMap(([c, q]) => Object.entries({
    price: q.price, change_pct: q.pct ?? 0, limit_up_price: q.limit_up ?? Number((q.price * 1.1).toFixed(2)),
    quote_time: q.time ?? "20261012093100", security_name: q.name ?? `股${c}`, turnover_amount: 1000,
  }).map(([field, value]) => ({ record_key: key(c), field, value, period: DAY }))),
});
const calEnv = () => ({
  status: "ok",
  evidence: Object.entries({ last_trading_day: DAY, previous_trading_day: "2026-10-09", is_today_trading_day: true, session_phase: "continuous" })
    .map(([field, value]) => ({ field, value, period: DAY })),
});
const LADDER = [{ code: "600825", name: "新华传媒", boards: 4, label: "4板", sector: "出版" }];
const BIG = Array.from({ length: 5 }, (_, i) => ({ code: String(600100 + i), name: `大${i}` }));

function world(over: Record<string, unknown> = {}) {
  const prices: Record<string, Q> = {};
  const calls: { endpoint: string; args?: Record<string, unknown> }[] = [];
  const fetch = async (_ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
    calls.push({ endpoint: req.endpoint, args: req.args });
    if (req.endpoint in over) {
      const v = over[req.endpoint];
      if (v instanceof Error) throw v;
      return { envelope: v as Record<string, unknown> };
    }
    if (req.endpoint === "fetch_trade_calendar") return { envelope: calEnv() };
    if (req.endpoint === "cn_shortline_ladder") return { envelope: { status: "ok", evidence: [], extra: { result: { quote_date: req.args!.date, sample_date: "2026-10-09", stocks: LADDER, highest: 4 } } } };
    if (req.endpoint === "cn_shortline_turnover_top") return { envelope: { status: "ok", evidence: [], extra: { result: { date: req.args!.date, stocks: [{ code: "300750", name: "宁德时代", rank: 1 }] } } } };
    if (req.endpoint === "cn_shortline_bigcaps") return { envelope: { status: "ok", evidence: [], extra: { result: { date: DAY, count: BIG.length, stocks: BIG } } } };
    if (req.endpoint === "tx_quotes_batch") {
      const codes = req.args!.codes as string[];
      return { envelope: quoteEnv(Object.fromEntries(codes.filter((c) => prices[c]).map((c) => [c, prices[c]!]))) };
    }
    throw new Error(`没料到的端点 ${req.endpoint}`);
  };
  return { fetch, calls, prices };
}

const seenPath = (ctx: ServiceContext) => path.join(ctx.dataRoot, RADAR_DIR_REL, "seen.json");
const readSeen = (ctx: ServiceContext) => JSON.parse(fs.readFileSync(seenPath(ctx), "utf8")) as { day: string; last_poll: string; keys: string[] };

const al = (o: Partial<Alert> & Pick<Alert, "code" | "name" | "kind">): Alert =>
  ({ ts: "09:33:30", change_pct: 2.1, price: 10.3, pct: 3, msg: "3 分钟 +2.1%(现价 10.3)", sources: [], ...o });

test("消息:正文只列公开名单的异动,名单归属不进推送;弹窗明细是全量;缺口与口径写进行文", () => {
  const pub1 = al({ code: "600825", name: "新华传媒", kind: "急拉", sources: ["昨日4板"] });
  const pub2 = al({ code: "300750", name: "宁德时代", kind: "封板", msg: "触及涨停 13.2", sources: ["自选", "昨日成交额前十"] });
  const priv = al({ code: "300999", name: "甲股", kind: "急跌", msg: "3 分钟 -2.0%(现价 9.8)", sources: ["自选"] });
  const m = radarMessage("2026-10-12", "09:33", [pub1, pub2, priv], ["行情这一轮分 2 批取,1 批没取到,稍后自动重试"]);
  assert.equal(m.title, "盘中异动雷达 2026-10-12 09:33");
  assert.equal(m.link, "/watch");
  assert.equal(m.dedupeKey, "radar:2026-10-12:09:33");
  assert.match(m.lines[0]!, /新增 3 条/);
  const body = m.lines.join("\n");
  assert.match(body, /600825/, "梯队股的异动进正文");
  assert.match(body, /昨日4板/, "公开名单标签照列");
  assert.doesNotMatch(body, /300999/, "只在自选名单里的异动不进正文(推送)");
  assert.doesNotMatch(m.lines.filter((l) => l.includes("300750")).join("\n"), /自选/, "混合名单只写公开标签");
  assert.match(body, /名单/, "私有异动写一条计数说明,不写身份");
  assert.ok(m.lines.some((l) => l.includes("行情这一轮分")), "缺口行在");
  assert.match(body, /口径:/);
  assert.match(body, /1\.5%/);
  assert.ok(m.detail, "有私有或截断时带弹窗明细");
  assert.equal(m.detail!.lines.length, 3);
  assert.match(m.detail!.lines.join("\n"), /300999/);
  assert.match(m.detail!.lines.join("\n"), /名单:.*自选/, "明细里写名单归属(只进收件箱)");
});

test("消息:超 10 条正文只列前 10、写剩余条数,明细是全量;全公开不超量就不带明细", () => {
  const many = Array.from({ length: 12 }, (_, i) => al({ code: `6009${String(i).padStart(2, "0")}`, name: `票${i}`, kind: "急拉", sources: ["大票"], ts: `09:${String(20 + i).padStart(2, "0")}:00` }));
  const m = radarMessage("2026-10-12", "09:40", many);
  assert.match(m.lines[0]!, /新增 12 条/);
  assert.equal(m.lines.filter((l) => /\(6009\d\d\) /.test(l)).length, 10, "正文最多列 10 条(口径行里也写着「急拉」,按代码数)");
  assert.ok(m.lines.some((l) => /另有 2 条没列出/.test(l)), "剩下的写条数并指路,不静默吞掉");
  assert.equal(m.detail?.lines.length, 12, "弹窗明细是完整清单");
  const m2 = radarMessage("2026-10-12", "09:40", many.slice(0, 3));
  assert.equal(m2.detail, undefined, "全公开、没截断就不带明细");
});

test("节拍:午休不轮询;门关不轮询也不推进节流;120 秒节流;没有新增不打扰收件箱", async () => {
  const ctx = tmpCtx();
  try {
    const w = world();
    assert.equal(await radarBeat(beatAt(ctx, sh("12:00")), { fetch: w.fetch }), undefined, "午休不是连续竞价,不轮询");
    assert.equal(w.calls.length, 0);
    assert.equal(await radarBeat(beatAt(ctx, sh("09:31"), { status: "closed", reason: "今天休市" }), { fetch: w.fetch }), undefined, "门关不联网");
    assert.equal(w.calls.length, 0);
    const first = await radarBeat(beatAt(ctx, sh("09:31")), { fetch: w.fetch });
    assert.ok(w.calls.some((c) => c.endpoint === "tx_quotes_batch"), "第一拍就轮询");
    assert.equal(first, undefined, "没有新增时静默(每分钟一拍,不刷节拍报告)");
    const before = w.calls.length;
    assert.equal(await radarBeat(beatAt(ctx, sh("09:32")), { fetch: w.fetch }), undefined, "120 秒内不再取");
    assert.equal(w.calls.length, before);
    assert.equal(await radarBeat(beatAt(ctx, sh("09:33:30")), { fetch: w.fetch }), undefined);
    assert.ok(w.calls.length > before, "节流过了再取");
    const seen = readSeen(ctx);
    assert.equal(seen.day, DAY);
    assert.ok(Date.parse(seen.last_poll));
    assert.deepEqual(seen.keys, []);
    assert.equal(RADAR_POLL_MS, 120_000, "节流间隔不小于急拉最短比较跨度(60 秒)、帧距在 3 分钟窗口内");
    assert.equal(RADAR_JOB.id, "intraday_radar");
    assert.equal(RADAR_JOB.label, "盘中异动雷达");
  } finally { clean(ctx); }
});

test("节拍:新异动进收件箱 —— 正文公开名单、明细全量;seen 记键;同价不重报;跨日 seen 重置", async () => {
  const ctx = tmpCtx();
  try {
    ledgerUpsert(ctx, { kind: "watch", record: { symbol: "300999", name: "甲股" } });
    const w = world();
    w.prices["600825"] = { price: 10, time: "20261012093100" };
    w.prices["300999"] = { price: 10, time: "20261012093100" };
    await radarBeat(beatAt(ctx, sh("09:31")), { fetch: w.fetch });
    w.prices["600825"] = { price: 10.3, time: "20261012093330" };
    w.prices["300999"] = { price: 10.35, time: "20261012093330" };
    const note = await radarBeat(beatAt(ctx, sh("09:33:30")), { fetch: w.fetch });
    assert.match(note ?? "", /新增 2 条/);
    const box = notifyOverview(ctx, { def: null }).inbox.items;
    assert.equal(box.length, 1);
    assert.equal(box[0]!.job, "intraday_radar");
    assert.equal(box[0]!.job_label, "盘中异动雷达");
    assert.equal(box[0]!.title, "盘中异动雷达 2026-10-12 09:33");
    const body = box[0]!.lines.join("\n");
    assert.match(body, /600825/, "梯队股(公开名单)的异动进正文");
    assert.match(body, /昨日4板/);
    assert.doesNotMatch(body, /300999/, "自选名单归属不进正文(推送)");
    assert.match(body, /名单/, "私有异动只写计数说明");
    assert.ok(box[0]!.detail, "弹窗明细");
    assert.match(box[0]!.detail!.lines.join("\n"), /300999/);
    assert.match(box[0]!.detail!.lines.join("\n"), /名单:.*自选/);
    const seen = readSeen(ctx);
    assert.equal(seen.keys.length, 2);
    assert.ok(seen.keys.every((k) => /^09:33:30\|(600825|300999)\|急拉$/.test(k)), `键是 ts|代码|种类:${seen.keys}`);
    // 同一拍价再轮询:没有新异动、不重报
    assert.equal(await radarBeat(beatAt(ctx, sh("09:36")), { fetch: w.fetch }), undefined);
    assert.equal(notifyOverview(ctx, { def: null }).inbox.total, 1);
    // 下一交易日:seen 重置;当天异动文件是空的 → 不重报旧异动
    w.prices["600825"] = { price: 10.4, time: "20261013093100" };
    const n2 = await radarBeat(beatAt(ctx, sh("09:31", "2026-10-13")), { fetch: w.fetch });
    assert.equal(n2, undefined);
    const seen2 = readSeen(ctx);
    assert.equal(seen2.day, "2026-10-13");
    assert.deepEqual(seen2.keys, []);
    assert.equal(notifyOverview(ctx, { def: null }).inbox.total, 1);
  } finally { clean(ctx); }
});

test("节拍:行情批失败 → 节拍报告带缺口原因,不进收件箱;节流照常推进", async () => {
  const ctx = tmpCtx();
  try {
    const w = world({ tx_quotes_batch: new Error("连不上") });
    const note = await radarBeat(beatAt(ctx, sh("09:31")), { fetch: w.fetch });
    assert.match(note ?? "", /没有新增/);
    assert.match(note ?? "", /行情/, "缺口原因进节拍报告(取不到的写明原因,不装成没事)");
    assert.equal(notifyOverview(ctx, { def: null }).inbox.total, 0);
    assert.ok(Date.parse(readSeen(ctx).last_poll), "失败了节流也推进,下一拍再试");
  } finally { clean(ctx); }
});
// 研究证据变化(A2):每日一个定时任务,逐主体比较最近两次运行的证据(插件声明的观测字段)。
// 只并列两值,不算变化率、不解读;上次看到的运行记在任务状态里,没有新运行就不报;
// evidence.json 坏了写缺口(写明原因),不足两次运行静默记基线;主体超量写剩余条数、明细进弹窗。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import type { JobContext } from "../src/notify.ts";
import { SUBJECTS_MAX, researchAlerts } from "../src/finance/research_alerts.ts";
import type { ServiceContext } from "../src/service.ts";

const DAY = "2026-10-12";

function tmpCtx(): ServiceContext {
  return { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-research-alerts-")), python: "python3", node: process.execPath };
}
const clean = (ctx: ServiceContext) => fs.rmSync(ctx.dataRoot, { recursive: true, force: true });

const mkJob = (ctx: ServiceContext, state: unknown): JobContext =>
  ({ ctx, day: DAY, now: new Date(`${DAY}T08:40:00+08:00`), signal: new AbortController().signal, state, manual: false });

interface Ev { field: string; value: unknown; period: string; unit?: string; source?: string }
function putRun(ctx: ServiceContext, id: string, m: { symbol: string; market: string; status?: string; finished_at: string }, evidence: Ev[]): void {
  const dir = path.join(ctx.dataRoot, "runs", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ status: "complete", ...m }));
  fs.writeFileSync(path.join(dir, "evidence.json"), JSON.stringify(evidence.map((e, i) => ({ id: `${id}-e${i}`, unit: "元", source: "tx_kline", ...e }))));
}

test("基线:第一次报最近两次运行的差(变化 / 新增并列两值);状态记住最新运行;没有新运行就不报", async () => {
  const ctx = tmpCtx();
  try {
    putRun(ctx, "r1", { symbol: "300308", market: "SZ", finished_at: "2026-10-10T02:00:00Z" }, [{ field: "price", value: 100, period: "2026-10-09" }]);
    putRun(ctx, "r2", { symbol: "300308", market: "SZ", finished_at: "2026-10-11T02:00:00Z" }, [
      { field: "price", value: 105, period: "2026-10-10" },
      { field: "revenue_cum", value: 2e9, period: "2026-09-30" },
    ]);
    const r1 = await researchAlerts(mkJob(ctx, undefined));
    assert.equal(r1.messages.length, 1);
    const m = r1.messages[0]!;
    assert.equal(m.title, `研究证据变化 ${DAY}`);
    assert.equal(m.link, "/research");
    assert.equal(m.dedupeKey, `research_alerts:${DAY}`);
    const body = m.lines.join("\n");
    assert.match(body, /300308/);
    assert.match(body, /r1 → r2/, "写清比的是哪两次运行");
    assert.match(body, /变化 1/);
    assert.match(body, /新增 1/);
    assert.match(body, /price.*100.*105/, "并列两值");
    assert.match(body, /revenue_cum/);
    assert.match(body, /口径:/);
    assert.doesNotMatch(body, /变化率|建议|显著/, "不算变化率、不解读、不写建议");
    assert.deepEqual(r1.state, { lastSeen: { SZ_300308: "r2" } }, "状态记住最新运行");

    // 同一状态再跑:没有新运行 → 不报消息,状态原样
    const r2 = await researchAlerts(mkJob(ctx, r1.state));
    assert.equal(r2.messages.length, 0);
    assert.match(r2.note ?? "", /没有/, "节拍报告写一句");
    assert.deepEqual(r2.state, { lastSeen: { SZ_300308: "r2" } });

    // 新运行出现:从记住的那次比到最新
    putRun(ctx, "r3", { symbol: "300308", market: "SZ", finished_at: "2026-10-12T02:00:00Z" }, [{ field: "price", value: 110, period: "2026-10-11" }]);
    const r3 = await researchAlerts(mkJob(ctx, r2.state));
    assert.equal(r3.messages.length, 1);
    const b3 = r3.messages[0]!.lines.join("\n");
    assert.match(b3, /r2 → r3/);
    assert.match(b3, /price.*105.*110/);
    assert.match(b3, /消失 1/, "上一轮的 revenue_cum 这轮没有 → 消失,照实列");
    assert.deepEqual(r3.state, { lastSeen: { SZ_300308: "r3" } });
  } finally { clean(ctx); }
});

test("缺口与基线:证据读不出来写缺口(带原因);只有一次运行的主体静默记基线", async () => {
  const ctx = tmpCtx();
  try {
    putRun(ctx, "solo1", { symbol: "600519", market: "SH", finished_at: "2026-10-10T02:00:00Z" }, [{ field: "price", value: 1500, period: "2026-10-09" }]);
    putRun(ctx, "c1", { symbol: "300750", market: "SZ", finished_at: "2026-10-10T02:00:00Z" }, [{ field: "price", value: 10, period: "2026-10-09" }]);
    putRun(ctx, "c2", { symbol: "300750", market: "SZ", finished_at: "2026-10-11T02:00:00Z" }, [{ field: "price", value: 11, period: "2026-10-10" }]);
    fs.writeFileSync(path.join(ctx.dataRoot, "runs", "c2", "evidence.json"), "不是 json");
    const r = await researchAlerts(mkJob(ctx, undefined));
    assert.equal(r.messages.length, 1, "有缺口就进收件箱,写明原因");
    const body = r.messages[0]!.lines.join("\n");
    assert.match(body, /300750/);
    assert.match(body, /evidence\.json/, "缺口说清是哪个主体的什么没取到");
    assert.doesNotMatch(body, /600519/, "只有一次运行:静默记基线,不打扰");
    assert.deepEqual(r.state, { lastSeen: { SH_600519: "solo1" } }, "缺口主体不推进状态,下一天再试");
  } finally { clean(ctx); }
});

test("超量:主体超过上限只列前几个、写剩余条数,弹窗明细是全量", async () => {
  const ctx = tmpCtx();
  try {
    for (let i = 0; i < SUBJECTS_MAX + 2; i++) {
      const sym = String(600000 + i);
      putRun(ctx, `a1_${i}`, { symbol: sym, market: "SH", finished_at: "2026-10-10T02:00:00Z" }, [{ field: "price", value: 10, period: "2026-10-09" }]);
      putRun(ctx, `a2_${i}`, { symbol: sym, market: "SH", finished_at: "2026-10-11T02:00:00Z" }, [{ field: "price", value: 11, period: "2026-10-10" }]);
    }
    const r = await researchAlerts(mkJob(ctx, undefined));
    assert.equal(r.messages.length, 1);
    const m = r.messages[0]!;
    const body = m.lines.join("\n");
    assert.match(body, new RegExp(`另有 ${2} 个主体没列出`), "超量的写条数,不静默吞掉");
    assert.equal(m.lines.filter((l) => /^\d{6}\(SH\) a1_\d+ → a2_\d+/.test(l)).length, SUBJECTS_MAX, "正文只列前几个主体");
    assert.ok(m.detail, "弹窗明细");
    assert.equal(m.detail!.lines.length, SUBJECTS_MAX + 2, "明细是全量");
    assert.deepEqual(Object.keys((r.state as { lastSeen: Record<string, string> }).lastSeen).length, SUBJECTS_MAX + 2, "状态给全部主体推进,不漏报明天的");
  } finally { clean(ctx); }
});

test("单主体字段超量:正文只列前几条字段,剩余写条数进明细", async () => {
  const ctx = tmpCtx();
  try {
    const ev = (v: number) => [
      { field: "price", value: v, period: "2026-10-09" },
      { field: "pe_ttm", value: v, period: "2026-10-09" },
      { field: "pb", value: v, period: "2026-10-09" },
      { field: "total_market_cap", value: v, period: "2026-10-09" },
    ];
    putRun(ctx, "b1", { symbol: "300308", market: "SZ", finished_at: "2026-10-10T02:00:00Z" }, ev(10));
    putRun(ctx, "b2", { symbol: "300308", market: "SZ", finished_at: "2026-10-11T02:00:00Z" }, ev(11));
    const r = await researchAlerts(mkJob(ctx, undefined));
    const m = r.messages[0]!;
    const body = m.lines.join("\n");
    assert.match(body, /变化 4/);
    assert.equal(m.lines.filter((l) => /^  \w+\(/.test(l)).length, 2, "正文每主体最多列 2 条字段");
    assert.ok(m.lines.some((l) => /还有 2 条/.test(l)), "剩余写条数");
    assert.ok(m.detail);
    assert.equal(m.detail!.lines.length, 4, "明细是全量字段行");
  } finally { clean(ctx); }
});
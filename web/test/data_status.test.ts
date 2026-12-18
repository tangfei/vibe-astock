// 数据源状态面板(系统配置 → 数据源):没探到的端点显示「未验证」;有检查时间没数据日期显示「数据日期未知」;
// 失败显示分类原因;partial 的降级说明(degraded)看得见;样本量 / 覆盖率 / 最近检查时间都在;缺口照列,不冒充健康。
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import type { DataStatusView } from "../src/verticals/finance/lib/dataStatus.ts";

const VIEW: DataStatusView = {
  checked_at: "2026-12-18T13:00:00",
  sample_note: "最新报告 2026-12-18T13:00:00 · 探过 4 / 197 个端点 · ok 2、partial 1、failed 1 · 部分覆盖",
  items: [
    { endpoint: "fetch_quote", source: "tencent", capability: "quote", declared: true, ready: true, probe_status: "ok", checked_at: "2026-12-18T13:00:00", data_as_of: null, latency_ms: 1200, degraded: null, reason: null },
    { endpoint: "cn_shortline_emotion", source: "eastmoney", capability: "shortline", declared: true, ready: true, probe_status: "unverified", checked_at: null, data_as_of: null, latency_ms: null, degraded: null, reason: null },
    { endpoint: "iwencai_search", source: "iwencai", capability: "other", declared: true, ready: false, probe_status: "failed", checked_at: "2026-12-18T13:00:00", data_as_of: null, latency_ms: 800, degraded: null, reason: "凭据被拒或缺失" },
    { endpoint: "em_board_fund_flow", source: "eastmoney", capability: "financial", declared: true, ready: true, probe_status: "partial", checked_at: "2026-12-18T13:00:00", data_as_of: null, latency_ms: 2100, degraded: "分页中途断了,只拿到 30 个", reason: null },
    { endpoint: "ghost_endpoint", source: "ghost", capability: "other", declared: false, ready: null, probe_status: "failed", checked_at: "2026-12-18T13:00:00", data_as_of: null, latency_ms: 300, degraded: null, reason: "连不上源" },
  ],
  gaps: ["这份报告只探了 4 / 197 个启用端点(可能是 --only / --layer 的部分跑):没探到 ≠ 健康"],
};

test("数据源状态面板:未验证 / 数据日期未知 / 失败原因 / partial 降级 / 样本说明与检查时间都看得见", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/components/DataStatusPanel.tsx");
    const html = r.html(mod.DataStatusPanel, { view: VIEW });
    const text = textOf(html);
    assert.ok(text.includes("未验证"), "没探到的端点显示「未验证」");
    assert.ok(text.includes("数据日期未知"), "有检查时间没数据日期 → 「数据日期未知」");
    assert.ok(text.includes("凭据被拒或缺失"), "失败显示分类原因");
    assert.ok(text.includes("分页中途断了,只拿到 30 个"), "partial 的降级说明看得见");
    assert.ok(text.includes("凭据未配置"), "ready=false → 凭据未配置");
    assert.ok(text.includes("凭据未知"), "注册表外的端点 → 凭据未知");
    assert.ok(text.includes("探过 4 / 197 个端点") && text.includes("部分覆盖"), "样本量与覆盖率可见");
    assert.ok(text.includes("2026-12-18T13:00:00"), "最近检查时间可见");
    assert.ok(text.includes("没探到 ≠ 健康"), "缺口照列");
    assert.ok(text.includes("fetch_quote") && text.includes("cn_shortline_emotion"), "端点名可见");
    assert.ok(text.includes("短线"), "capability 分类头(短线)");
    assert.ok(text.includes("1200 ms") || text.includes("1200ms"), "耗时可见");
  });
});

test("backend.dataStatus 打 /view/data_status:GET 读视图", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(VIEW), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const v = await backend.dataStatus();
    assert.equal(v.items.length, 5);
    assert.equal(v.checked_at, "2026-12-18T13:00:00");
    assert.match(calls[0].url, /\/view\/data_status$/, "读打视图端点");
    assert.equal(calls[0].init?.method ?? "GET", "GET");
  } finally {
    globalThis.fetch = prev;
  }
});
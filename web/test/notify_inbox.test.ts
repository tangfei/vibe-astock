import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { WEBHOOK_KINDS, formatInboxTime, jobStatusLabel, type InboxItem } from "../src/verticals/finance/lib/notify.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const read = (p: string) => readFileSync(new URL(`../src/verticals/finance/${p}`, import.meta.url), "utf8");

test("任务状态文案:运行中优先,没跑过与今天不运行分开", () => {
  assert.deepEqual(jobStatusLabel({ status: "ok", running: true }), { text: "运行中", tone: "muted" });
  assert.deepEqual(jobStatusLabel({ status: "ok", running: false }), { text: "已运行", tone: "ok" });
  assert.deepEqual(jobStatusLabel({ status: "failed", running: false }), { text: "失败", tone: "bad" });
  assert.deepEqual(jobStatusLabel({ status: "blocked", running: false }), { text: "等待中", tone: "warn" });
  assert.deepEqual(jobStatusLabel({ status: "skipped", running: false }), { text: "今天不运行", tone: "muted" });
  assert.deepEqual(jobStatusLabel({ status: null, running: false }), { text: "还没运行过", tone: "muted" });
});

test("收件箱时间:当天只显示时分,跨天带日期,坏时间不显示", () => {
  const now = new Date(2026, 9, 8, 18, 0);
  assert.doesNotMatch(formatInboxTime(new Date(2026, 9, 8, 15, 41).toISOString(), now), /10/);
  assert.match(formatInboxTime(new Date(2026, 9, 8, 15, 41).toISOString(), now), /15:41/);
  assert.match(formatInboxTime(new Date(2026, 9, 7, 15, 41).toISOString(), now), /10.*07.*15:41/);
  assert.equal(formatInboxTime("not-a-date", now), "");
});

test("三种群机器人都有接入说明,企业微信不出签名框", () => {
  assert.deepEqual(WEBHOOK_KINDS.map((k) => k.kind), ["feishu", "wecom", "dingtalk"]);
  assert.equal(WEBHOOK_KINDS.find((k) => k.kind === "wecom")!.signLabel, null);
  for (const k of WEBHOOK_KINDS) assert.ok(k.hint.length > 20, k.kind);
});

test("前端调用:读走 GET,写走 POST JSON,测试只带渠道 id", async () => {
  const prev = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body as string | undefined });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.notify();
    await backend.notifyAction("inbox/read", { all: true });
    await backend.notifyTest("system");
  } finally { globalThis.fetch = prev; }
  assert.deepEqual(calls.map((c) => [c.url, c.method]), [["/api/notify", "GET"], ["/api/notify/inbox/read", "POST"], ["/api/notify/test", "POST"]]);
  assert.deepEqual(JSON.parse(calls[1]!.body!), { all: true });
  assert.deepEqual(JSON.parse(calls[2]!.body!), { channel: "system" });
});

test("提醒页:地址和密钥用密码框、不进本地存储,说明只在程序运行时生效,不给买卖建议", () => {
  const page = read("pages/Inbox.tsx");
  assert.match(page, /aria-label="Webhook 地址" type="password" autoComplete="off"/);
  assert.match(page, /type="password" autoComplete="off" spellCheck=\{false\} value=\{secret\}/);
  assert.doesNotMatch(page, /localStorage|storageSet|sessionStorage/);
  assert.match(page, /电脑关机或程序没开时不会运行/);
  assert.match(page, /只列事实,不给买卖建议/);
  assert.match(page, /NOTIFY_CHANGED/);
  const layout = read("components/layout/Layout.tsx");
  assert.match(read("lib/nav.ts"), /\{ to: "\/inbox", label: "提醒", icon: "Bell" \}/);
  // 未读数：「提醒」二级和它所在的一级都显示（组收起、侧栏收成图标时也看得到）
  assert.match(layout, /aria-describedby=\{inbox && unread > 0 \? \(inFlyout \? "nav-inbox-unread-flyout" : "nav-inbox-unread"\)/);
  assert.match(layout, /const describedBy = inbox && unread > 0 \? "nav-section-unread" : undefined;/);
  assert.match(layout, /\{inbox && unreadPill\("nav-section-unread"\)\}/);
});

// ────────────────────────── 渲染测试：弹窗看全（helpers/render.ts，断言用户看得到的内容） ──────────────────────────

const mkItem = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: "i1", at: "2026-12-10T09:41:05.000Z", job: "news_watch", job_label: "快讯监测",
  title: "快讯监测 2026-12-10 10:30", lines: ["新增 12 条:", "另有 2 条没列出(弹窗或资讯雷达页可查)"],
  detail: { title: "新增快讯(全部 12 条)", lines: Array.from({ length: 12 }, (_, i) => `09:${String(i).padStart(2, "0")} 财联社 · 标题${i}`) },
  link: "/intel/telegraph", read: false, kind: "message", ...over,
});

test("收件箱条目渲染：截断的消息给「查看全部 N 条」按钮;没截断的不给;打开按钮带着链接", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/pages/Inbox.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const render = (item: InboxItem) => textOf(r.html(() => createElement(MemoryRouter, null,
      createElement(mod.InboxItemRow, { item, onRead: () => {}, onOpenDetail: () => {} })), {}));
    const withDetail = render(mkItem());
    assert.match(withDetail, /查看全部 12 条/, "截断的消息给看全按钮");
    assert.match(withDetail, /新增 12 条:/);
    assert.match(withDetail, /另有 2 条没列出\(弹窗或资讯雷达页可查\)/);
    assert.match(withDetail, /标为已读/, "未读的消息给标已读按钮");
    const html = r.html(() => createElement(MemoryRouter, null,
      createElement(mod.InboxItemRow, { item: mkItem(), onRead: () => {}, onOpenDetail: () => {} })), {});
    assert.match(html, /href="\/intel\/telegraph"/, "「打开」直达资讯雷达的全市场快讯页");
    assert.doesNotMatch(render(mkItem({ detail: undefined })), /查看全部/, "没截断的不给按钮");
    assert.doesNotMatch(render(mkItem({ read: true })), /标为已读/, "已读的不给标已读按钮");
    assert.doesNotMatch(render(mkItem({ link: undefined })), /打开/, "没链接的不给打开");
  });
});

test("弹窗正文渲染：标题、说明与完整清单一条不少", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/pages/Inbox.tsx");
    const html = r.html(mod.InboxDetailBody, { detail: mkItem().detail! });
    const text = textOf(html);
    assert.match(text, /新增快讯\(全部 12 条\)/);
    assert.match(text, /只列事实,不给买卖建议/);
    for (let i = 0; i < 12; i++) assert.ok(text.includes(`标题${i}`), `第 ${i} 条要在弹窗里`);
    assert.match(html, /id="inbox-detail-title"/, "标题挂在 aria-labelledby 指的地方");
  });
});

test("操作失败的原因不被随后的自动重读冲掉（第四轮审计 C7）", () => {
  const src = read("pages/Inbox.tsx");
  const load = src.slice(src.indexOf("const load = useCallback"), src.indexOf("useEffect(() => { void load(); }"));
  assert.match(load, /setLoadError\(""\)/);
  assert.doesNotMatch(load, /setActError/, "重读只管读取失败，不碰操作失败");
  assert.match(src, /const error = actError \|\| loadError;/);
});

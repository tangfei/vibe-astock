import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { graphRenderer } from "./helpers/ssr.ts";
import { withRenderer } from "./helpers/render.ts";

test("归档保留公司与代码并补充状态、真实时间，缺失值不猜", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = await createServer({ root, server: { middlewareMode: true }, appType: "custom" });
  try {
    const { createElement, renderToStaticMarkup } = await graphRenderer(server);
    const { ResearchRunItem, ResearchFailureNotice } = await server.ssrLoadModule("/src/verticals/finance/components/ResearchRunItem.tsx");
    const render = (status: string | null, started_at: string | null) => renderToStaticMarkup(createElement(ResearchRunItem, {
      run: { run_id: "distinct-run", name: "中际旭创", symbol: "300308", status, started_at }, onOpen: () => {},
    }));
    const html = render("complete", "2026-09-06T09:00:00+08:00");
    for (const text of ["中际旭创", "300308", "完成", "开始", "2026-09-06T09:00:00+08:00", 'type="button"']) assert.ok(html.includes(text), text);
    assert.match(render("failed", null), /失败/);
    assert.match(render("unvalidated", null), /未通过校验/);
    assert.doesNotMatch(render("unvalidated", null), /完成/);
    assert.match(render(null, "bad"), /状态未知/);
    assert.match(render(null, "bad"), /时间未记录/);
    assert.doesNotMatch(render("failed", null), /Invalid Date|1970/);
    const notice = renderToStaticMarkup(createElement(ResearchFailureNotice, { failure: {
      code: "quota", message: "模型额度耗尽", action: "等待恢复后重新发起", retryable: false,
    } }));
    assert.match(notice, /模型额度耗尽/); assert.match(notice, /已保存的资料/);
    assert.match(notice, /href="\/settings"/); assert.match(notice, /可继续研究/);
  } finally { await server.close(); }
});

test("归档有可用断点时同时显示继续研究和全部重跑", async () => {
  await withRenderer(async ({ load, html }) => {
    const { ResearchRunItem } = await load("/src/verticals/finance/components/ResearchRunItem.tsx");
    const row = (resumeStage: string | null) => html(ResearchRunItem, {
      run: { run_id: "r1", symbol: "002608", status: "interrupted", resume_stage: resumeStage },
      onOpen: () => {}, onResume: () => {}, onRerun: () => {}, resumeStageLabel: "成稿",
    });
    assert.match(row("report"), /继续研究/);
    assert.match(row("report"), /从「成稿」阶段继续/);
    assert.match(row("report"), /全部重跑/);
    assert.doesNotMatch(row(null), /继续研究/);
    assert.match(row(null), /全部重跑/);
  });
});

test("归档行显式带打开 / 删除 / 重跑按钮;已中断算终态可删,进行中禁删,没记标的不出重跑", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = await createServer({ root, server: { middlewareMode: true }, appType: "custom" });
  try {
    const { createElement, renderToStaticMarkup } = await graphRenderer(server);
    const { ResearchRunItem } = await server.ssrLoadModule("/src/verticals/finance/components/ResearchRunItem.tsx");
    const row = (status: string | null, symbol: string | null = "300308") => renderToStaticMarkup(createElement(ResearchRunItem, {
      run: { run_id: "r1", name: "中际旭创", symbol, status, started_at: "2026-09-06T09:00:00+08:00" },
      onOpen: () => {}, onDelete: () => {}, onRerun: () => {}, deleting: false,
    }));
    // 已中断 = 进程记录没了:按钮全在、删除可用(后端放行)
    const interrupted = row("interrupted");
    assert.match(interrupted, /已中断/);
    for (const text of ["打开", "删除", "重跑"]) assert.ok(interrupted.includes(text), text);
    assert.doesNotMatch(interrupted, / disabled=""/, "已中断是终态,删除 / 重跑都可用");
    // 进行中:删除按钮禁着,重跑也不出(没结束不能重跑)
    const running = row("running");
    assert.match(running, /进行中/);
    assert.match(running, / disabled=""/, "还在跑,删除按钮禁用");
    assert.doesNotMatch(running, /重跑/, "进行中的运行不出重跑按钮");
    // 完成:可删可重跑(按钮都不禁)
    assert.doesNotMatch(row("complete"), / disabled=""/);
    // 没记下标的的运行:重跑无从发起,按钮不出
    assert.doesNotMatch(row("failed", null), /重跑/);
    assert.match(row("failed", null), /删除/);
  } finally { await server.close(); }
});

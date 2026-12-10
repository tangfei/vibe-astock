import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { brandingFile, defaultBranding, readBranding, writeBranding } from "../src/branding.ts";
import { serviceContext, ServiceError, type ServiceContext } from "../src/service.ts";
import { runView, runViewAction } from "../src/views.ts";

/** 每个用例一个空数据根:branding.json 只写进这里,不碰仓库的 .local/ */
function mk(t: { after(fn: () => void): void }): { ctx: ServiceContext; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vra-branding-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = serviceContext({ env: { ...process.env, VRA_DATA_ROOT: dir } });
  assert.equal(brandingFile(ctx), path.join(dir, "branding.json"), "数据根要跟着 VRA_DATA_ROOT 走");
  return { ctx, dir };
}

test("没写过文件时读默认:字标、强调词、标语来自 brand.ts,logo 为空", (t) => {
  const { ctx } = mk(t);
  const b = readBranding(ctx);
  assert.deepEqual(b, defaultBranding());
  assert.ok(b.name.length > 0 && b.name.includes(b.accent), "强调词默认是字标的一段");
});

test("写后读 round-trip;patch 只改给到的字段", (t) => {
  const { ctx, dir } = mk(t);
  writeBranding(ctx, { name: "我的复盘台", accent: "复盘台" });
  assert.deepEqual(readBranding(ctx), { name: "我的复盘台", accent: "复盘台", tagline: defaultBranding().tagline, logo: null });
  writeBranding(ctx, { tagline: "换一行标语" });
  const b = readBranding(ctx);
  assert.equal(b.name, "我的复盘台", "没给到的字段保持原样");
  assert.equal(b.tagline, "换一行标语");
  assert.ok(fs.existsSync(path.join(dir, "branding.json")), "落盘在数据目录");
});

test("校验:强调词必须是字标子串;空 / 超长直接拒", (t) => {
  const { ctx } = mk(t);
  assert.throws(() => writeBranding(ctx, { name: "ABCDE", accent: "ZZ" }), (e: unknown) => e instanceof ServiceError && e.code === "bad_request");
  assert.throws(() => writeBranding(ctx, { name: "   " }), ServiceError);
  assert.throws(() => writeBranding(ctx, { name: "x".repeat(25) }), ServiceError);
  assert.throws(() => writeBranding(ctx, { tagline: "y".repeat(61) }), ServiceError);
  assert.throws(() => writeBranding(ctx, { name: 42 }), ServiceError);
});

test("logo 只收 png / jpeg / svg+xml 的 data URL,解码后 ≤ 256 KB", (t) => {
  const { ctx } = mk(t);
  const ok = `data:image/png;base64,${Buffer.from("hi").toString("base64")}`;
  assert.equal(writeBranding(ctx, { logo: ok }).logo, ok);
  assert.throws(() => writeBranding(ctx, { logo: "data:text/html;base64,cGg=" }), ServiceError);
  assert.throws(() => writeBranding(ctx, { logo: "https://example.com/a.png" }), ServiceError);
  assert.throws(() => writeBranding(ctx, { logo: `data:image/png;base64,${Buffer.alloc(256 * 1024 + 32).toString("base64")}` }), ServiceError);
});

test("reset 回默认;坏文件逐字段回退,不让一页坏配置挡住侧栏", (t) => {
  const { ctx, dir } = mk(t);
  writeBranding(ctx, { name: "临时名字" });
  writeBranding(ctx, { reset: true });
  assert.deepEqual(readBranding(ctx), defaultBranding());
  fs.writeFileSync(path.join(dir, "branding.json"), "{ 坏掉的 json", "utf8");
  assert.deepEqual(readBranding(ctx), defaultBranding());
  fs.writeFileSync(path.join(dir, "branding.json"), JSON.stringify({ name: "  a\u0000b  ", accent: "名字里没有", tagline: 42, logo: "x" }), "utf8");
  const b = readBranding(ctx);
  assert.equal(b.name, "ab", "控制字符去掉、trim");
  assert.equal(b.accent, "", "强调词不是子串就清空(单色)");
  assert.equal(b.tagline, defaultBranding().tagline);
  assert.equal(b.logo, null);
});

test("视图登记:run 读配置、act 写配置", async (t) => {
  const { ctx } = mk(t);
  const signal = new AbortController().signal;
  assert.deepEqual(await runView(ctx, "branding", {}, signal), defaultBranding());
  const saved = await runViewAction(ctx, "branding", { name: "视图改的名" }, signal);
  assert.equal((saved as { name: string }).name, "视图改的名");
  assert.equal((await runView(ctx, "branding", {}, signal) as { name: string }).name, "视图改的名");
});
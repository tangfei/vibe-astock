// 全市场快讯的原文链接:证据 note 解析(摘要与 url 的取法)、外链守卫、条目行渲染。
// 口径:源站给了原文链接(https)→ 标题是新开窗口的外链;没给或不安全 → 纯文字,不假装有链接。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { safeExternalUrl, telegraphNote } from "../src/verticals/finance/lib/telegraph.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const PAGE = "/src/verticals/finance/pages/Intel.tsx";

// ────────────────────────── note 解析与外链守卫 ──────────────────────────

test("note 解析:url 按结尾锚定取;摘要去掉前缀键;摘要里含「; 」不误切", () => {
  // 财联社:content=…; url=…(取数层 extra_keys 顺序,content 在前 url 在最后)
  assert.deepEqual(telegraphNote("content=正文开头; url=https://www.cls.cn/detail/2559445"),
    { summary: "正文开头", url: "https://www.cls.cn/detail/2559445" });
  // 东财 7x24:summary=…; url=…
  assert.deepEqual(telegraphNote("summary=某摘要; url=https://finance.eastmoney.com/a/202612113953318144.html"),
    { summary: "某摘要", url: "https://finance.eastmoney.com/a/202612113953318144.html" });
  // 摘要正文里自带「; url=foo bar 」也不误切 —— 取结尾那个真 url
  assert.deepEqual(telegraphNote("content=提到 ; url=foo bar 字样; url=https://www.cls.cn/detail/9"),
    { summary: "提到 ; url=foo bar 字样", url: "https://www.cls.cn/detail/9" });
  // 只有摘要 / 只有链接
  assert.deepEqual(telegraphNote("content=只有摘要"), { summary: "只有摘要", url: "" });
  assert.deepEqual(telegraphNote("url=https://www.cls.cn/detail/1"), { summary: "", url: "https://www.cls.cn/detail/1" });
  // url 值里带 = 与 & (查询参数)不截断
  assert.equal(telegraphNote("content=x; url=https://a.cn/p?b=1&c=2").url, "https://a.cn/p?b=1&c=2");
  // 没有 note / 空 note:两样都是空串
  for (const bad of [undefined, null, "", "   ", 42]) assert.deepEqual(telegraphNote(bad), { summary: "", url: "" });
});

test("外链守卫:只放行小写 https 开头;http / javascript: / data: / 非字符串一律当没有", () => {
  assert.equal(safeExternalUrl("https://www.cls.cn/detail/1"), "https://www.cls.cn/detail/1");
  assert.equal(safeExternalUrl("  https://finance.eastmoney.com/a/1.html  "), "https://finance.eastmoney.com/a/1.html");
  assert.equal(safeExternalUrl("HTTP://a.cn"), "", "大写 scheme 当可疑");
  assert.equal(safeExternalUrl("http://a.cn"), "");
  assert.equal(safeExternalUrl("javascript:alert(1)"), "");
  assert.equal(safeExternalUrl("data:text/html,x"), "");
  assert.equal(safeExternalUrl(""), "");
  assert.equal(safeExternalUrl(null), "");
  assert.equal(safeExternalUrl(42), "");
});

// ────────────────────────── 条目行渲染 ──────────────────────────

const ITEM = { key: "cls_telegraph|2026-12-11 11:20:35|某快讯标题|某快讯", ts: "2026-12-11 11:20", hm: "11:20", title: "某快讯标题", summary: "正文开头", source: "财联社" };

test("条目行:有原文链接 → 标题是新开窗口的外链;时间 / 来源 / 摘要照常可见", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PAGE);
    const html = r.html(() => createElement(mod.TelegraphItemRow, { item: { ...ITEM, url: "https://www.cls.cn/detail/2559445" } }), {});
    assert.match(html, /href="https:\/\/www\.cls\.cn\/detail\/2559445"/);
    assert.match(html, /target="_blank"/);
    assert.match(html, /rel="noopener noreferrer"/, "新开窗口必须带 noopener");
    assert.match(html, /title="打开原文"/);
    const t = textOf(html);
    assert.match(t, /11:20/);
    assert.match(t, /财联社/);
    assert.match(t, /某快讯标题/);
    assert.match(t, /正文开头/);
  });
});

test("条目行:没链接 / 链接不安全 → 纯文字,不出现 <a>;没摘要不渲染摘要行", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load(PAGE);
    const Row = (url: string, summary: string) =>
      r.html(() => createElement(mod.TelegraphItemRow, { item: { ...ITEM, url, summary } }), {});
    const plain = Row("", "正文开头");
    assert.ok(!plain.includes("<a "), "没链接就不该有 <a>");
    assert.match(textOf(plain), /某快讯标题/);
    assert.match(textOf(plain), /正文开头/);
    const js = Row("javascript:alert(1)", "");
    assert.ok(!js.includes("<a "), "javascript: 链接当没有");
    assert.ok(!js.includes("javascript:"), "不安全串一个字都不上屏");
    assert.match(textOf(js), /某快讯标题/);
    const noSummary = Row("https://www.cls.cn/detail/1", "");
    assert.ok(!noSummary.includes("正文开头"), "摘要为空不渲染摘要行");
    assert.match(textOf(noSummary), /某快讯标题/);
    // 摘要与链接同现互不影响
    const both = Row("https://finance.eastmoney.com/a/1.html", "某摘要");
    assert.match(textOf(both), /某摘要/);
    assert.match(both, /href="https:\/\/finance\.eastmoney\.com\/a\/1\.html"/);
  });
});
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { BRAND_MARK, PRODUCT_TAGLINE } from "../src/verticals/finance/lib/brand.ts";

const DEFAULT_NAME = `${BRAND_MARK[0]}${BRAND_MARK[1]}`;

test("品牌与外观卡片:首屏给出默认字标、标语和 logo 占位,按钮齐全", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/components/BrandingCard.tsx");
    const html = r.html(mod.BrandingCard, {});
    const text = textOf(html);
    for (const t of ["品牌与外观", "字标名称", "强调词", "标语小字", "选择 logo", "保存配置", "恢复默认"]) {
      assert.ok(text.includes(t), `看得见:${t}`);
    }
    // 输入框的默认值来自 brand.ts(后端没起也不挡页面)
    assert.ok(html.includes(`value="${DEFAULT_NAME}"`), "字标名称默认值");
    assert.ok(html.includes(`value="${PRODUCT_TAGLINE}"`), "标语默认值");
    assert.ok(html.includes("branding.json"), "说清存在哪");
  });
});

test("backend.branding / brandingSave 打 /view/branding:读用 GET,存用 POST + JSON body", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ name: "n", accent: "n", tagline: "t", logo: null }),
      { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    assert.deepEqual(await backend.branding(), { name: "n", accent: "n", tagline: "t", logo: null });
    await backend.brandingSave({ name: "z" });
    assert.match(calls[0].url, /\/view\/branding$/, "读打视图端点");
    assert.match(calls[1].url, /\/view\/branding$/, "存也打同一个视图端点");
    assert.equal(calls[1].init?.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { name: "z" }, "patch 原样交给后端");
  } finally {
    globalThis.fetch = prev;
  }
});
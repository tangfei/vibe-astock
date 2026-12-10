import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_THEME_ID, LIGHT_DEFAULT_ID, THEMES, migrateThemeId, themeById,
} from "../src/verticals/finance/lib/themes.ts";
import { withRenderer, textOf } from "./helpers/render.ts";

test("主题登记:四套完整主题、两深两浅,id 唯一、名与签齐全", () => {
  assert.equal(THEMES.length, 4);
  assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length, "id 不重复");
  assert.equal(THEMES.filter((t) => t.kind === "dark").length, 2, "两套深色");
  assert.equal(THEMES.filter((t) => t.kind === "light").length, 2, "两套浅色");
  for (const t of THEMES) {
    assert.ok(t.label && t.blurb, `${t.id} 有名有描述`);
    for (const hex of [t.swatch.bg, t.swatch.card, t.swatch.accent]) {
      assert.match(hex, /^#[0-9A-Fa-f]{6}$/, `${t.id} 的色签 ${hex} 是合法 hex`);
    }
  }
  // 深浅切换按钮的两端回落主题都必须登记在册
  assert.ok(themeById(DEFAULT_THEME_ID).kind === "dark", "暗侧回落是深色主题");
  assert.ok(themeById(LIGHT_DEFAULT_ID).kind === "light", "亮侧回落是浅色主题");
});

test("themeById / migrateThemeId:旧值与坏值回默认,不抛错", () => {
  assert.equal(themeById("qingci").id, "qingci");
  assert.equal(themeById("nope").id, DEFAULT_THEME_ID);
  assert.equal(themeById(null).id, DEFAULT_THEME_ID);
  assert.equal(themeById(undefined).id, DEFAULT_THEME_ID);
  assert.equal(migrateThemeId("dark"), DEFAULT_THEME_ID, "旧暗色值 → 默认深色主题");
  assert.equal(migrateThemeId("light"), LIGHT_DEFAULT_ID, "旧亮色值 → 默认浅色主题");
  assert.equal(migrateThemeId("dailan"), "dailan", "登记过的主题名原样通过");
  assert.equal(migrateThemeId(null), DEFAULT_THEME_ID);
  assert.equal(migrateThemeId("whatever"), DEFAULT_THEME_ID);
});

test("主题仓库:改一次通知所有订阅者;同值不通知;坏值回默认;退订后不再通知", async () => {
  await withRenderer(async (r) => {
    const store = await r.load("/src/verticals/finance/hooks/useTheme.ts");
    assert.equal(store.currentThemeId(), DEFAULT_THEME_ID, "什么都没记时回默认");

    let hits = 0;
    const unsub = store.subscribeTheme(() => hits++);
    store.setThemeId("dailan");
    assert.equal(store.currentThemeId(), "dailan");
    assert.equal(hits, 1, "改主题通知订阅者");

    store.setThemeId("dailan");
    assert.equal(hits, 1, "设成同一个主题不重复通知");

    store.setThemeId("nope");
    assert.equal(store.currentThemeId(), DEFAULT_THEME_ID, "认不出的值回默认");
    assert.equal(hits, 2);

    unsub();
    store.setThemeId("qingci");
    assert.equal(store.currentThemeId(), "qingci");
    assert.equal(hits, 2, "退订后不再被通知");
  });
});

test("系统配置 → 品牌与外观:四个主题都看得见,选中恰好一个且是刚设的那个", async () => {
  await withRenderer(async (r) => {
    const store = await r.load("/src/verticals/finance/hooks/useTheme.ts");
    store.setThemeId("qingci");
    const mod = await r.load("/src/verticals/finance/components/BrandingCard.tsx");
    const html = r.html(mod.BrandingCard, {});
    const text = textOf(html);

    for (const t of THEMES) {
      assert.ok(text.includes(t.label), `看得见主题:${t.label}`);
      assert.ok(text.includes(t.kind === "dark" ? "深色" : "浅色"), `${t.label} 标了深浅`);
    }
    assert.match(html, /role="radiogroup"/, "是一组单选");
    assert.ok(text.includes("立即生效"), "说清点一下就用、不用保存");

    const checked = html.match(/aria-checked="true"/g) || [];
    assert.equal(checked.length, 1, "恰好选中一个");
    const at = html.indexOf('aria-checked="true"');
    const segment = html.slice(at, html.indexOf("</button>", at));
    assert.ok(segment.includes("青瓷"), `选中的是刚设的青瓷,实际段:${segment.slice(0, 80)}`);
  });
});
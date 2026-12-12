import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_THEME_ID, LIGHT_DEFAULT_ID, SCHEME_STORAGE_KEY, THEMES,
  migrateScheme, migrateThemeId, themeById,
} from "../src/verticals/finance/lib/themes.ts";
import { withRenderer, textOf } from "./helpers/render.ts";

/** Node 没有 localStorage:给仓库垫一个内存存储,「vr-scheme 存过」这条路才测得到
    (storage.ts 的读写在调用时取全局 localStorage,垫上就生效;测完拆掉,不污染别的测试) */
function withStorageShim<T>(fn: (mem: Map<string, string>) => Promise<T>): Promise<T> {
  const mem = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, writable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    },
  });
  return fn(mem).finally(() => { delete (globalThis as Record<string, unknown>).localStorage; });
}

/** 每个 token 块必须给全的 20 槽(图表调色板吃 chart-*,漏一块就吃兜底色) */
const SLOTS = [
  "background", "foreground", "card", "card-foreground", "primary", "primary-foreground",
  "accent", "accent-foreground", "muted", "muted-foreground", "destructive", "destructive-foreground",
  "border", "success", "danger", "warning", "info", "chart-grid", "chart-text", "chart-axis",
];

test("风格族登记:九族、顺序固定、id 唯一、默认模式四暗五明、明暗双签齐全", () => {
  assert.equal(THEMES.length, 9);
  assert.deepEqual(THEMES.map((t) => t.id), ["moye", "dailan", "xuanzhi", "qingci", "yuebai", "xiangye", "songyan", "jianghong", "ziwan"], "族顺序固定(与 index.css 块序、首屏 defaults 一致;12-12 加的三族排最后)");
  assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length, "id 不重复");
  assert.equal(THEMES.filter((t) => t.defaultScheme === "dark").length, 4, "四族默认黑暗(松烟、紫菀 12-12 加入)");
  assert.equal(THEMES.filter((t) => t.defaultScheme === "light").length, 5, "五族默认明亮(绛红 12-12 加入)");
  for (const t of THEMES) {
    assert.ok(t.label && t.blurb, `${t.id} 有名有描述`);
    for (const mode of ["light", "dark"] as const) {
      for (const hex of [t.swatch[mode].bg, t.swatch[mode].card, t.swatch[mode].accent]) {
        assert.match(hex, /^#[0-9A-Fa-f]{6}$/, `${t.id} ${mode} 侧色签 ${hex} 是合法 hex`);
      }
    }
  }
  // 模式切换按钮的两端回落族都必须登记在册
  assert.equal(themeById(DEFAULT_THEME_ID).defaultScheme, "dark", "暗侧回落族默认黑暗");
  assert.equal(themeById(LIGHT_DEFAULT_ID).defaultScheme, "light", "亮侧回落族默认明亮");
});

test("migrateThemeId / migrateScheme:旧值与坏值回默认,不抛错", () => {
  assert.equal(themeById("qingci").id, "qingci");
  assert.equal(themeById("xiangye").id, "xiangye");
  assert.equal(themeById("nope").id, DEFAULT_THEME_ID);
  assert.equal(themeById(null).id, DEFAULT_THEME_ID);
  assert.equal(themeById(undefined).id, DEFAULT_THEME_ID);
  assert.equal(migrateThemeId("dark"), DEFAULT_THEME_ID, "旧暗色值 → 墨夜");
  assert.equal(migrateThemeId("light"), LIGHT_DEFAULT_ID, "旧亮色值 → 宣纸");
  assert.equal(migrateThemeId("dailan"), "dailan", "登记过的族名原样通过");
  assert.equal(migrateThemeId("yuebai"), "yuebai");
  assert.equal(migrateThemeId(null), DEFAULT_THEME_ID);
  assert.equal(migrateThemeId("whatever"), DEFAULT_THEME_ID);
  // 模式:dark / light 放行;没存过或坏值取族的默认模式
  assert.equal(migrateScheme("dark", "xuanzhi"), "dark", "宣纸也能开黑暗");
  assert.equal(migrateScheme("light", "moye"), "light", "墨夜也能开明亮");
  assert.equal(migrateScheme(null, "moye"), "dark");
  assert.equal(migrateScheme(null, "xiangye"), "light");
  assert.equal(migrateScheme("nope", "dailan"), "dark", "坏值取族默认");
  assert.equal(migrateScheme(undefined, "yuebai"), "light");
});

test("主题仓库:换族与翻模式各自通知;同值不通知;坏值回默认;换族保留已存模式;退订不通知", async () => {
  await withStorageShim(async (mem) => {
    await withRenderer(async (r) => {
      const store = await r.load("/src/verticals/finance/hooks/useTheme.ts");
      assert.equal(store.currentThemeId(), DEFAULT_THEME_ID, "什么都没记时回默认族");
      assert.equal(store.currentScheme(), "dark", "墨夜默认黑暗");

      let hits = 0;
      const unsub = store.subscribeTheme(() => hits++);
      store.setThemeId("dailan");
      assert.equal(store.currentThemeId(), "dailan");
      assert.equal(hits, 1, "换族通知订阅者");
      assert.equal(store.currentScheme(), "dark", "靛蓝也默认黑暗");

      store.setThemeId("dailan");
      assert.equal(hits, 1, "设成同一个族不重复通知");

      store.setThemeId("nope");
      assert.equal(store.currentThemeId(), DEFAULT_THEME_ID, "认不出的值回默认");
      assert.equal(hits, 2);

      // 族内翻模式:族不变、模式变、vr-scheme 记下来
      store.setScheme("light");
      assert.equal(store.currentThemeId(), DEFAULT_THEME_ID, "翻模式不换族");
      assert.equal(store.currentScheme(), "light");
      assert.equal(mem.get(SCHEME_STORAGE_KEY), "light", "模式只记在这台浏览器的 localStorage");
      assert.equal(hits, 3, "翻模式通知订阅者");

      // 模式存着时换族:保留已存模式,不跟新族默认走(靛蓝默认黑暗,这里仍是明亮)
      store.setThemeId("dailan");
      assert.equal(store.currentThemeId(), "dailan");
      assert.equal(store.currentScheme(), "light", "已存模式换族保留");

      // 清掉已存模式再换族:取新族的默认模式
      mem.delete(SCHEME_STORAGE_KEY);
      store.setThemeId("xuanzhi");
      assert.equal(store.currentScheme(), "light", "模式没存过取宣纸默认明亮");
      store.setThemeId("moye");
      assert.equal(store.currentScheme(), "dark", "模式没存过取墨夜默认黑暗");

      unsub();
      const before = hits;
      store.setThemeId("qingci");
      assert.equal(store.currentThemeId(), "qingci");
      assert.equal(hits, before, "退订后不再被通知");
    });
  });
});

test("useTheme().toggle:族内翻明暗,族不动,订阅者被通知", async () => {
  await withRenderer(async (r) => {
    const store = await r.load("/src/verticals/finance/hooks/useTheme.ts");
    let hits = 0;
    store.subscribeTheme(() => hits++);
    let exposed: { theme: { id: string }; scheme: string; dark: boolean; toggle: () => void } | null = null;
    const Probe = () => { exposed = store.useTheme(); return null; };
    r.html(Probe, {});
    assert.equal(exposed!.theme.id, DEFAULT_THEME_ID);
    assert.equal(exposed!.dark, true, "墨夜默认黑暗");
    exposed!.toggle();
    assert.equal(store.currentThemeId(), DEFAULT_THEME_ID, "toggle 族内翻、不跨族跳");
    assert.equal(store.currentScheme(), "light");
    r.html(Probe, {}); // 重渲染一次,拿当前模式的新闭包
    assert.equal(exposed!.dark, false, "翻过来后 dark=false");
    exposed!.toggle();
    assert.equal(store.currentScheme(), "dark", "再翻回黑暗");
    assert.equal(store.currentThemeId(), DEFAULT_THEME_ID);
    assert.equal(hits, 2, "每次真翻都通知");
  });
});

test("跨文件同步:THEMES 名单 == 首屏 defaults == index.css 族块,每块 20 槽齐全, :root 与墨夜黑暗块同值", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const ids = THEMES.map((t) => t.id);

  // 首屏脚本:defaults 列全族、模式与登记表一致、类名轨道和 applyThemeClasses 一致
  const m = html.match(/var defaults = \{([^}]+)\}/);
  assert.ok(m, "首屏脚本里有 defaults 映射");
  const entries = [...m![1].matchAll(/(\w+):\s*"(dark|light)"/g)];
  assert.deepEqual(entries.map((e) => e[1]).sort(), [...ids].sort(), "首屏 defaults 与登记表同名单");
  for (const t of THEMES) {
    const e = entries.find((x) => x[1] === t.id);
    assert.equal(e?.[2], t.defaultScheme, `${t.id} 的首屏默认模式与登记表一致`);
  }
  assert.match(html, /classList\.add\("theme-" \+ id, scheme\)/, "首屏类名与 applyThemeClasses 同轨道(usePalette 只听 class)");

  // index.css::root → 各族[明亮块, 黑暗叠加],块序固定(同特异性靠源序;.dark 恒压明亮块)
  const selectors = [":root", ...ids.flatMap((id) => [`.theme-${id}`, `.theme-${id}.dark`])];
  let last = -1;
  for (const sel of selectors) {
    const at = css.indexOf(`${sel} {`);
    assert.ok(at >= 0, `index.css 有 ${sel} 块`);
    assert.ok(at > last, `${sel} 块排在前一块之后`);
    last = at;
  }

  const slotsOf = (sel: string): Record<string, string> => {
    const at = css.indexOf(`${sel} {`);
    const body = css.slice(at, css.indexOf("}", at));
    const out: Record<string, string> = {};
    for (const mm of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[mm[1]!] = mm[2]!.trim();
    return out;
  };
  for (const sel of selectors) {
    const slots = slotsOf(sel);
    for (const slot of SLOTS) assert.ok(slot in slots, `${sel} 块含 --${slot}`);
    for (const [name, v] of Object.entries(slots)) {
      if (name === "radius") continue; // --radius 只在 :root
      // 值必须是裸 HSL 三元组:tailwind 的 hsl(var(--x)) 和 chartPalette 都按空格切
      assert.match(v, /^[\d.]+ [\d.]+% [\d.]+%$/, `${sel} 的 --${name} 是裸 HSL 三元组,实际:${v}`);
    }
  }

  // :root 兜底与墨夜·黑暗块逐字同步(手工同步的两份,注释互指,这条守卫钉住)
  const root = slotsOf(":root");
  delete root.radius;
  assert.deepEqual(root, slotsOf(".theme-moye.dark"), ":root 与 .theme-moye.dark 逐字同值");
});

test("系统配置 → 品牌与外观:九族都看得见、恰好选中一个且是刚设的、明暗双签与模式切换在", async () => {
  await withRenderer(async (r) => {
    const store = await r.load("/src/verticals/finance/hooks/useTheme.ts");
    store.setThemeId("qingci");
    const mod = await r.load("/src/verticals/finance/components/BrandingCard.tsx");
    const html = r.html(mod.BrandingCard, {});
    const text = textOf(html);

    for (const t of THEMES) assert.ok(text.includes(t.label), `看得见族:${t.label}`);
    assert.ok(text.includes("默认 · 黑暗"), "默认族带着默认模式徽章");
    assert.ok(text.includes("明亮") && text.includes("黑暗"), "模式切换两档可见");
    assert.ok(text.includes("立即生效"), "说清点一下就用、不用保存");
    assert.match(html, /role="radiogroup"/, "是一组单选");
    assert.equal((html.match(/background:#/g) ?? []).length, 54, "九族 × 明暗双签 × 三格全部渲染");

    const checked = html.match(/aria-checked="true"/g) || [];
    assert.equal(checked.length, 1, "恰好选中一个");
    const at = html.indexOf('aria-checked="true"');
    const segment = html.slice(at, html.indexOf("</button>", at));
    assert.ok(segment.includes("青瓷"), `选中的是刚设的青瓷,实际段:${segment.slice(0, 80)}`);
  });
});
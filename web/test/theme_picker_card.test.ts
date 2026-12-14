import assert from "node:assert/strict";
import test from "node:test";
import { THEMES } from "../src/verticals/finance/lib/themes.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

/** 「外观」分页(member)与「品牌与外观」(管理员)里的选择器共用 ThemePicker:
    member 版(installLevel=false)只写自己的浏览器空间;管理员版还写后端安装级默认。 */
test("外观卡片:九族都看得见、默认族带徽章、明暗双签与模式切换在", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/components/ThemePickerCard.tsx");
    const html = r.html(mod.ThemePickerCard, { installLevel: false });
    const text = textOf(html);

    for (const t of THEMES) assert.ok(text.includes(t.label), `看得见族:${t.label}`);
    assert.equal((html.match(/role="radio"/g) ?? []).length, THEMES.length, "一族一个单选");
    assert.match(html, /role="radiogroup"/, "是一组单选");
    assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 1, "恰好选中一个");
    assert.ok(text.includes("默认 · 黑暗"), "默认族带着默认模式徽章");
    assert.ok(text.includes("立即生效"), "说清点一下就用、不用保存");
    assert.equal((html.match(/background:#/g) ?? []).length, THEMES.length * 6, "九族 × 明暗双签 × 三格全部渲染");
    assert.ok(text.includes("模式"), "明亮 / 黑暗切换在");
    // member 版文案:族只记自己浏览器,换浏览器会跟上管理员的安装级默认
    assert.ok(text.includes("只记在这台浏览器里"), "member 版说清存哪");
    assert.ok(text.includes("安装级默认"), "member 版说清换浏览器会跟上什么");
  });
});

test("installLevel 两版文案各说各的:管理员写安装级默认,member 不承诺", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/components/ThemePickerCard.tsx");
    const admin = textOf(r.html(mod.ThemePicker, { installLevel: true }));
    assert.ok(admin.includes("也写进后端的安装级默认"), "管理员版说清会写安装级默认");
    const member = textOf(r.html(mod.ThemePickerCard, { installLevel: false }));
    assert.ok(!member.includes("也写进后端的安装级默认"), "member 版不承诺写安装级");
    assert.ok(member.includes("会跟上管理员定的安装级默认"), "member 版说清跟随管理员默认");
  });
});
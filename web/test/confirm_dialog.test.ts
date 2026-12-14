import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { textOf, withRenderer } from "./helpers/render.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DIALOG = "/src/verticals/finance/components/ui/ConfirmDialog.tsx";

test("确认弹窗是有风格的页内 dialog:标题、正文、取消 / 确定,danger 给危险色", async () => {
  await withRenderer(async (r) => {
    const { ConfirmDialog } = await r.load(DIALOG);
    const html = r.html(ConfirmDialog, {
      request: {
        title: "删除研究归档",
        message: "删除「中际旭创」的这次研究归档？\n\n其原始数据 / 计算 / 报告会一并删除，不可恢复。",
        danger: true, confirmLabel: "删除",
      },
      onCancel: () => {}, onConfirm: () => {},
    });
    const text = textOf(html);
    for (const t of ["删除研究归档", "其原始数据 / 计算 / 报告会一并删除，不可恢复。", "取消", "删除"]) assert.ok(text.includes(t), t);
    assert.match(html, /role="dialog"/);
    assert.match(html, /aria-modal="true"/);
    assert.match(html, /aria-labelledby=/);
    assert.match(html, /bg-destructive/, "删除 / 清空这类动作的确定按钮走危险色");
    // 没给标题就用「请确认」;非危险动作的确定按钮走主色
    const plain = r.html(ConfirmDialog, { request: { message: "用「江苏国信」重新发起一次研究?" }, onCancel: () => {}, onConfirm: () => {} });
    const plainText = textOf(plain);
    assert.ok(plainText.includes("请确认"), plainText);
    assert.ok(plainText.includes("重新发起一次研究"), plainText);
    assert.match(plain, /bg-primary/);
    assert.doesNotMatch(plain, /bg-destructive/);
    // 进出场动画:进场挂 pop-in / fade-in,宿主给 closing 时换 pop-out / fade-out(时长与 reduced-motion 门禁在 index.css)
    assert.match(html, /confirm-pop-in/);
    assert.match(html, /confirm-fade-in/);
    assert.doesNotMatch(html, /confirm-pop-out/);
    const leaving = r.html(ConfirmDialog, { request: { message: "弹一个?" }, closing: true, onCancel: () => {}, onConfirm: () => {} });
    assert.match(leaving, /confirm-pop-out/);
    assert.match(leaving, /confirm-fade-out/);
  });
});

test("askConfirm 在宿主没挂上的环境不吞问题:SSR 回落 false,宿主空时不渲染", async () => {
  await withRenderer(async (r) => {
    const { askConfirm, ConfirmHost } = await r.load(DIALOG);
    assert.equal(await askConfirm({ message: "弹一个?" }), false, "SSR 环境没有 window / 宿主,回落 false 而不是挂起");
    assert.equal(r.html(ConfirmHost, {}), "", "没有待确认的请求时宿主什么都不渲染");
  });
});

test("源码里不再出现原生 confirm / alert / prompt 弹窗(绝不能出现类门禁;ConfirmDialog 的无宿主回落除外)", () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
  const offenders: string[] = [];
  for (const f of walk(path.join(ROOT, "src"))) {
    if (f.endsWith("ConfirmDialog.tsx")) continue; // 无宿主回落是唯一允许写 window.confirm 的地方
    const src = fs.readFileSync(f, "utf8");
    if (/(window\.confirm\(|window\.alert\(|window\.prompt\(|(^|[^.\w$])confirm\(|(^|[^.\w$])alert\(|(^|[^.\w$])prompt\()/m.test(src)) {
      offenders.push(path.relative(ROOT, f));
    }
  }
  assert.deepEqual(offenders, [], "确认 / 提示一律走 ConfirmDialog 的 askConfirm,不再用浏览器原生弹窗");
});
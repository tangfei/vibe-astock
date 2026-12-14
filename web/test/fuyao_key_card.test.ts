import assert from "node:assert/strict";
import test from "node:test";
import { backend } from "../src/verticals/finance/lib/backend.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const KEY = "fk-TESTfake1234567890abcdef";   // 假 key:测试夹具里不放真的

test("扶摇密钥:读状态走 GET,保存 / 清除走 POST {key}", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ source: "none", masked: null, env_also_set: false, valid: false }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.fuyaoKey();
    await backend.setFuyaoKey(KEY);
    await backend.setFuyaoKey(null);
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(calls[0].url, "/api/settings/fuyao-key");
  assert.equal(calls[0].init?.method, undefined);
  assert.equal(calls[1].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { key: KEY });
  assert.deepEqual(JSON.parse(String(calls[2].init?.body)), { key: null });
});

test("扶摇密钥卡片:各状态渲染用户看得到的内容,只看得到打码后的样子", async () => {
  await withRenderer(async (r) => {
    const mod = await r.load("/src/verticals/finance/components/FuyaoKeyCard.tsx");
    const View = mod.FuyaoKeyCardView;
    const base = {
      editing: false, draft: "", busy: false, err: "", probe: { state: "idle", msg: "" } as const,
      onDraftChange: () => {}, onStartEdit: () => {}, onCancel: () => {}, onSave: () => {}, onClear: () => {}, onProbe: () => {},
    };
    const saved = { source: "saved" as const, masked: "fk-T***cdef", env_also_set: false, valid: true };

    // 没配:说清用途、去向、不填照旧;给输入框;不给「测试连接」
    const none = textOf(r.html(View, { ...base, st: { source: "none", masked: null, env_also_set: false, valid: false } }));
    assert.ok(none.includes("同花顺金融数据 API"), "标题");
    assert.ok(none.includes("六个端点"), "说清换来什么");
    assert.ok(none.includes("缺 key"), "说清不填时的表现");
    assert.ok(none.includes("fuyao.aicubes.cn"), "说清去向");
    assert.ok(!none.includes("测试连接"), "没配就没有可测的");
    assert.match(r.html(View, { ...base, st: { source: "none", masked: null, env_also_set: false, valid: false } }), /type="password"/, "密钥输入框是密码样式");

    // 已填:打码、修改 / 清除 / 测试连接;原文一个字都不出现
    const savedHtml = r.html(View, { ...base, st: { ...saved, env_also_set: true } });
    const savedText = textOf(savedHtml);
    // textOf 会把标签换成空格,「已填：」和打码值之间隔一个空格,分开断言
    assert.ok(savedText.includes("已填：") && savedText.includes("fk-T***cdef"), "打码后的样子");
    assert.ok(savedText.includes("环境变量也设着，以页面保存的为准"), "并存时以页面为准");
    assert.ok(savedText.includes("修改") && savedText.includes("清除") && savedText.includes("测试连接"));
    assert.ok(!savedHtml.includes(KEY) && !savedHtml.includes("TESTfake"), "卡片只拿到 masked");

    // 环境变量来源:只读一行 + 「在页面里另存一份」
    const envText = textOf(r.html(View, { ...base, st: { source: "env", masked: "fk-T***cdef", env_also_set: false, valid: true } }));
    assert.ok(envText.includes("HITHINK_FINANCE_API_KEY"));
    assert.ok(envText.includes("在页面里另存一份"));
    assert.ok(envText.includes("测试连接"), "环境变量有效也能测");

    // 环境变量格式不对:明说当没设
    const envBad = textOf(r.html(View, { ...base, st: { source: "env", masked: "ba***ke", env_also_set: false, valid: false } }));
    assert.ok(envBad.includes("格式不对，当没设"));

    // 编辑态:密码输入框 + 取消;测试连接先收起
    const editingHtml = r.html(View, { ...base, st: saved, editing: true, draft: "sk-fake" });
    assert.match(editingHtml, /type="password"/);
    assert.match(editingHtml, /同花顺金融数据 API 密钥/, "输入框有可访问的名字");
    const editingText = textOf(editingHtml);
    assert.ok(editingText.includes("取消"));
    assert.ok(!editingText.includes("测试连接"));

    // 测试结果:成功一行、失败带原因(role=alert)
    const okText = textOf(r.html(View, { ...base, st: saved, probe: { state: "ok", msg: "涨停统计接通（数据日 2026-12-14）" } }));
    assert.ok(okText.includes("涨停统计接通（数据日 2026-12-14）"));
    const failedHtml = r.html(View, { ...base, st: saved, probe: { state: "failed", msg: "缺少 HITHINK_FINANCE_API_KEY" } });
    assert.ok(textOf(failedHtml).includes("测试失败：缺少 HITHINK_FINANCE_API_KEY"));
    assert.match(failedHtml, /role="alert"/);

    // 服务端带回的错误原样显示
    const errText = textOf(r.html(View, { ...base, st: saved, err: "远程访问模式下只有管理员能在页面里修改数据源密钥" }));
    assert.ok(errText.includes("远程访问模式下只有管理员能在页面里修改数据源密钥"));
  });
});
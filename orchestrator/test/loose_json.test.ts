import assert from "node:assert/strict";
import test from "node:test";
import { parseModelJson, stripCodeFence } from "../src/loose_json.ts";
import "../src/finance/register.ts";
import { parseHeadlineTranslationReply } from "../src/chat.ts";

test("剥围栏:整段被 ``` 包住才剥;裸 JSON 原样;JSON 后面还带散文的不猜", () => {
  const fenced = "```json\n{\"a\":1}\n```";
  assert.deepEqual(parseModelJson(fenced)?.value, { a: 1 });
  assert.equal(parseModelJson(fenced)?.repaired, "fence");
  assert.deepEqual(parseModelJson("```json\n\n{\"a\":1}\n\n```")?.value, { a: 1 });
  assert.deepEqual(parseModelJson("{\"a\":1}")?.value, { a: 1 });
  assert.equal(parseModelJson("{\"a\":1}")?.repaired, null);
  assert.equal(parseModelJson("{\"a\":1}\n后面还有一句散文") , null, "半截围栏不猜");
  assert.equal(stripCodeFence("{\"a\":1}"), "{\"a\":1}");
  assert.equal(stripCodeFence("```json\n{\"a\":1}\n```"), "{\"a\":1}");
});

test("修不了的形状不悄悄猜:返回 null,调用方走原来的报错路径", () => {
  assert.equal(parseModelJson("{\"a\":1,}"), null, "尾逗号等更花的坏法留给 jsonrepair 一类修复库");
  assert.equal(parseModelJson(""), null);
  assert.equal(parseModelJson("   "), null);
  assert.equal(parseModelJson("不是 JSON"), null);
  assert.equal(parseModelJson("```json\n{\"a\":1,\n```"), null, "围栏里还是坏的");
});

test("接线:标题翻译被围栏包住也能解析(此前这种形态整轮直接失败)", () => {
  const items = [{ id: "h1", title: "旧标题一" }, { id: "h2", title: "旧标题二" }];
  const reply = "```json\n{\"items\":[{\"id\":\"h1\",\"zh\":\"情绪回暖,涨停家数回升\"}]}\n```";
  const out = parseHeadlineTranslationReply(reply, items, 10);
  assert.deepEqual(out.items, [{ id: "h1", zh: "情绪回暖,涨停家数回升" }]);
});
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

test("jsonrepair 修形状:尾逗号 / 单引号 / 截断 / 弯引号 → repaired=repair;值仍要过调用方校验", () => {
  const comma = parseModelJson("{\"a\":1,}");
  assert.deepEqual(comma?.value, { a: 1 });
  assert.equal(comma?.repaired, "repair");
  const quotes = parseModelJson("{'a':1}");
  assert.deepEqual(quotes?.value, { a: 1 });
  assert.equal(quotes?.repaired, "repair");
  const truncated = parseModelJson("{\"a\":[1,2");
  assert.deepEqual(truncated?.value, { a: [1, 2] });
  assert.equal(truncated?.repaired, "repair");
  const smart = parseModelJson("{“a”:1}");
  assert.deepEqual(smart?.value, { a: 1 });
  assert.equal(smart?.repaired, "repair");
  const unterminated = parseModelJson("{\"a\": \"abc}");
  assert.deepEqual(unterminated?.value, { a: "abc" });
  assert.equal(unterminated?.repaired, "repair");
  const arr = parseModelJson("[1,2,]");
  assert.deepEqual(arr?.value, [1, 2]);
  assert.equal(arr?.repaired, "repair");
  // 围栏里还是坏的:剥完围栏再修形状
  const fencedBad = parseModelJson("```json\n{\"a\":1,\n```");
  assert.deepEqual(fencedBad?.value, { a: 1 });
  assert.equal(fencedBad?.repaired, "repair");
});

test("修不了 / 不该修的 shapes:返回 null,调用方走原来的报错路径", () => {
  assert.equal(parseModelJson(""), null);
  assert.equal(parseModelJson("   "), null);
  assert.equal(parseModelJson("不是 JSON"), null, "纯散文不修成一个字符串冒充修好");
  assert.equal(parseModelJson("{\"a\":1} {\"b\":2}"), null, "两段 JSON 拼在一起不猜");
  assert.equal(parseModelJson("{\"a\":1}\n后面还有一句散文"), null, "JSON 后带散文不猜");
});

test("接线:标题翻译被围栏包住也能解析(此前这种形态整轮直接失败)", () => {
  const items = [{ id: "h1", title: "旧标题一" }, { id: "h2", title: "旧标题二" }];
  const reply = "```json\n{\"items\":[{\"id\":\"h1\",\"zh\":\"情绪回暖,涨停家数回升\"}]}\n```";
  const out = parseHeadlineTranslationReply(reply, items, 10);
  assert.deepEqual(out.items, [{ id: "h1", zh: "情绪回暖,涨停家数回升" }]);
});
import test from "node:test";
import assert from "node:assert/strict";

import { needsSharedModelReseed } from "../src/core/lib/llmSeed.ts";

const v2 = (source: unknown): string => JSON.stringify({ schemaVersion: 2, source });

test("selfhosted + 回环 / 内网 baseURL 的存量配置要重播成共享模型", () => {
  assert.equal(needsSharedModelReseed(v2({ provider: "selfhosted", baseURL: "http://localhost:18771/v1", apiKey: "", model: "m" })), true);
  assert.equal(needsSharedModelReseed(v2({ provider: "selfhosted", baseURL: "http://127.0.0.1:18771/v1", apiKey: "", model: "m" })), true);
  assert.equal(needsSharedModelReseed(v2({ provider: "selfhosted", baseURL: "http://10.20.30.40:18771/v1", apiKey: "", model: "m" })), true);
  assert.equal(needsSharedModelReseed(v2({ provider: "selfhosted", baseURL: "http://10.0.0.5:18771/v1", apiKey: "", model: "m" })), true);
  assert.equal(needsSharedModelReseed(v2({ provider: "selfhosted", baseURL: "http://172.20.1.7:18771/v1", apiKey: "", model: "m" })), true);
});

test("不该重播的:模板自带地址(无 baseURL)/ 已是共享模型 / 别家端点 / 公网地址", () => {
  assert.equal(needsSharedModelReseed(v2({ provider: "selfhosted", baseURL: "", apiKey: "", model: "m" })), false, "无 baseURL = 地址由服务端模板解析,不动");
  assert.equal(needsSharedModelReseed(v2({ provider: "installation-default", baseURL: "http://localhost:18771/v1", apiKey: "", model: "m" })), false);
  assert.equal(needsSharedModelReseed(v2({ provider: "openai-compatible", baseURL: "http://localhost:11434/v1", apiKey: "k", model: "m" })), false, "自填端点指向本机可能是用户自己的服务,不替用户换大脑");
  assert.equal(needsSharedModelReseed(v2({ provider: "selfhosted", baseURL: "https://gw.example.com/v1", apiKey: "", model: "m" })), false, "公网地址过得了远程闸,不动");
  assert.equal(needsSharedModelReseed(v2({ provider: "cli-claude", baseURL: "", apiKey: "", model: "m" })), false);
});

test("旧平铺格式与读不出的 JSON 退回文本特征;null 不动", () => {
  assert.equal(needsSharedModelReseed(JSON.stringify({ provider: "selfhosted", baseURL: "http://127.0.0.1:18771/v1" })), true, "v2 之前的平铺格式");
  assert.equal(needsSharedModelReseed("{坏块 selfhosted localhost"), true, "解析不出时按旧文本特征判");
  assert.equal(needsSharedModelReseed("{坏块 openai-compatible localhost"), false, "文本特征也要求 selfhosted");
  assert.equal(needsSharedModelReseed(null), false);
});
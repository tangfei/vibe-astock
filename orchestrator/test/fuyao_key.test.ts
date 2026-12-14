import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import "../src/finance/register.ts";   // 测试文件也是入口:凭据设置项由金融插件声明
import { FUYAO_KEY_CREDENTIAL, FUYAO_KEY_FILE, FUYAO_KEY_VAR, FuyaoKeyError, fuyaoKeyStatus, fuyaoKeyValue, maskFuyaoKey, normalizeFuyaoKey, readSavedFuyaoKey, saveFuyaoKey } from "../src/finance/fuyao_key.ts";
import { authEnvValue } from "../src/saved_credentials.ts";
import { ServiceError, setCredential } from "../src/service.ts";

const setFuyaoKey = (ctx: { dataRoot: string }, input: unknown, env: NodeJS.ProcessEnv, role: "admin" | "member" = "admin") =>
  setCredential(ctx, "fuyao-key", { key: input }, env, role) as { source: string };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vra-fuyao-"));
const noEnv: NodeJS.ProcessEnv = {};
const KEY = "fk-TESTfake1234567890abcdef";   // 假 key:测试夹具里不放真的

test("扶摇密钥:去首尾空白,只收可打印 ASCII 单段", () => {
  assert.equal(normalizeFuyaoKey(`  ${KEY} \n`), KEY);
  for (const [bad, why] of [
    ["", "空"], ["   ", "空"],
    ["fk-TEST fake 123", "空格或换行"],
    ["fk-TEST\nfake", "空格或换行"],
    ["密钥-测试", "英文字母"],
    ["fk-café-test", "英文字母"],
    ["a".repeat(201), "太长"],
  ] as const) {
    assert.throws(() => normalizeFuyaoKey(bad), (e: unknown) => e instanceof FuyaoKeyError && e.code === "bad_fuyao_key" && e.message.includes(why), bad);
  }
});

test("扶摇密钥:打码只露头尾,短 key 只露头两个字符", () => {
  assert.equal(maskFuyaoKey(KEY), "fk-T***cdef");
  assert.equal(maskFuyaoKey("short"), "sh***");
  assert.equal(maskFuyaoKey(""), "***");
});

test("扶摇密钥:保存 0600、清除、坏输入不覆盖原来的", () => {
  const root = tmp();
  try {
    assert.deepEqual(fuyaoKeyStatus(root, noEnv), { source: "none", masked: null, env_also_set: false, valid: false });
    assert.equal(fuyaoKeyValue(root, noEnv), null);
    const st = saveFuyaoKey(root, `  ${KEY}  `, noEnv);
    assert.deepEqual(st, { source: "saved", masked: "fk-T***cdef", env_also_set: false, valid: true });
    const file = path.join(root, FUYAO_KEY_FILE);
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).key, KEY);
    assert.deepEqual(fs.readdirSync(root), [FUYAO_KEY_FILE], "不留临时文件");
    assert.equal(fuyaoKeyValue(root, noEnv), KEY);

    assert.throws(() => saveFuyaoKey(root, "fk-TEST fake", noEnv), FuyaoKeyError);
    assert.throws(() => saveFuyaoKey(root, "密钥", noEnv), FuyaoKeyError);
    assert.throws(() => saveFuyaoKey(root, 42, noEnv), FuyaoKeyError);
    assert.throws(() => saveFuyaoKey(root, { key: KEY }, noEnv), FuyaoKeyError);
    assert.equal(readSavedFuyaoKey(root), KEY, "填错不覆盖原来的");

    assert.deepEqual(saveFuyaoKey(root, "   ", noEnv), { source: "none", masked: null, env_also_set: false, valid: false });
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(saveFuyaoKey(root, null, noEnv), { source: "none", masked: null, env_also_set: false, valid: false }, "没有文件时清除也不报错");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("扶摇密钥:坏文件当没填,不拖垮取数", () => {
  const root = tmp();
  const file = path.join(root, FUYAO_KEY_FILE);
  try {
    for (const body of ["{oops", "null", "[]", JSON.stringify({ key: 42 }), JSON.stringify({ key: "  " }), JSON.stringify({ key: "含空白 fk" }), JSON.stringify({ other: KEY })]) {
      fs.writeFileSync(file, body);
      assert.equal(readSavedFuyaoKey(root), null, body);
      assert.equal(fuyaoKeyStatus(root, noEnv).source, "none", body);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("扶摇密钥:设置页保存的优先,环境变量是兜底且不合格当没设", () => {
  const root = tmp();
  const envKey = "fk-env1234567890abcdef";
  try {
    // 只有环境变量
    assert.deepEqual(fuyaoKeyStatus(root, { [FUYAO_KEY_VAR]: KEY }), { source: "env", masked: "fk-T***cdef", env_also_set: false, valid: true });
    assert.equal(fuyaoKeyValue(root, { [FUYAO_KEY_VAR]: KEY }), KEY);
    // 环境变量空白当没设
    assert.deepEqual(fuyaoKeyStatus(root, { [FUYAO_KEY_VAR]: "  " }), { source: "none", masked: null, env_also_set: false, valid: false });
    // 环境变量不合格:当没设,状态里 valid=false
    for (const bad of ["fk bad", "密钥"]) {
      assert.equal(fuyaoKeyValue(root, { [FUYAO_KEY_VAR]: bad }), null, bad);
      assert.equal(authEnvValue(FUYAO_KEY_VAR, root, { [FUYAO_KEY_VAR]: bad }), undefined, bad);
      assert.equal(fuyaoKeyStatus(root, { [FUYAO_KEY_VAR]: bad }).valid, false, bad);
    }
    // 两者并存:保存的赢,状态提示环境变量也设着
    saveFuyaoKey(root, KEY, noEnv);
    const both = { [FUYAO_KEY_VAR]: envKey };
    assert.equal(fuyaoKeyValue(root, both), KEY, "设置页保存的优先");
    assert.deepEqual(fuyaoKeyStatus(root, both), { source: "saved", masked: "fk-T***cdef", env_also_set: true, valid: true });
    assert.equal(authEnvValue(FUYAO_KEY_VAR, root, both), KEY);
    // 删掉保存的,回到环境变量
    saveFuyaoKey(root, null, noEnv);
    assert.equal(fuyaoKeyValue(root, both), envKey);
    assert.equal(fuyaoKeyStatus(root, both).source, "env");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("扶摇密钥:每用户空间(远程模式取数)读写都回到机器级那份", () => {
  const root = tmp();
  const userRoot = path.join(root, "users", "0123456789abcdef");
  try {
    fs.mkdirSync(userRoot, { recursive: true });
    saveFuyaoKey(root, KEY, noEnv);   // 设置接口写在机器级根
    assert.equal(readSavedFuyaoKey(userRoot), KEY);   // 取数在用户空间读同一份
    assert.equal(fuyaoKeyValue(userRoot, noEnv), KEY);
    assert.equal(authEnvValue(FUYAO_KEY_VAR, userRoot, noEnv), KEY);
    assert.equal(fuyaoKeyStatus(userRoot, noEnv).source, "saved");
    saveFuyaoKey(userRoot, "fk-user1234567890ab", noEnv);   // 用户空间保存也落机器级
    assert.equal(readSavedFuyaoKey(root), "fk-user1234567890ab");
    assert.equal(fs.existsSync(path.join(userRoot, FUYAO_KEY_FILE)), false, "密钥文件不落用户目录");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("凭据声明:字段齐、authEnvValue 走垂类口径、未声明的变量不受影响", () => {
  assert.equal(FUYAO_KEY_CREDENTIAL.id, "fuyao-key");
  assert.equal(FUYAO_KEY_CREDENTIAL.envVar, FUYAO_KEY_VAR);
  assert.equal(FUYAO_KEY_CREDENTIAL.bodyField, "key");
  assert.equal(FUYAO_KEY_CREDENTIAL.adminEditableInRemote, true);
  const root = tmp();
  try {
    saveFuyaoKey(root, KEY, noEnv);
    assert.equal(authEnvValue(FUYAO_KEY_VAR, root, noEnv), KEY);
    assert.equal(authEnvValue("IWENCAI_API_KEY", root, { IWENCAI_API_KEY: "k" }), "k", "未声明的变量只认环境变量");
    assert.equal(authEnvValue("IWENCAI_API_KEY", root, { IWENCAI_API_KEY: "" }), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("设置页入口:远程模式下 fuyao-key 管理员可改、member 拒;sec-contact 照旧锁死", () => {
  const root = tmp();
  const ctx = { dataRoot: root };
  try {
    assert.equal(setFuyaoKey(ctx, KEY, { VRA_REMOTE: "1" }, "admin").source, "saved", "声明了 adminEditableInRemote:远程模式管理员可改");
    assert.throws(() => setFuyaoKey(ctx, null, { VRA_REMOTE: "1" }, "member"), (e: unknown) => e instanceof ServiceError && e.code === "remote_forbidden");
    assert.equal(readSavedFuyaoKey(root), KEY, "member 被拒后原值还在");
    assert.throws(() => setCredential(ctx, "sec-contact", { contact: "Zhang San z@example.com" }, { VRA_REMOTE: "1" }, "admin"),
      (e: unknown) => e instanceof ServiceError && e.code === "remote_forbidden", "没声明的凭据连管理员也锁");

    // 本机模式:类型不对按原因拒、错误码原样带出、清除
    for (const bad of [undefined, 42, ["fk-test"], { key: "x" }]) {
      assert.throws(() => setFuyaoKey(ctx, bad, noEnv), (e: unknown) => e instanceof ServiceError && e.code === "bad_fuyao_key", JSON.stringify(bad));
    }
    assert.throws(() => setFuyaoKey(ctx, "fk-TEST fake", noEnv), (e: unknown) => e instanceof ServiceError && e.code === "bad_fuyao_key" && e.message.includes("空格"));
    assert.equal(setFuyaoKey(ctx, KEY, noEnv).source, "saved");
    assert.equal(setFuyaoKey(ctx, null, noEnv).source, "none");
    assert.equal(fs.existsSync(path.join(root, FUYAO_KEY_FILE)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
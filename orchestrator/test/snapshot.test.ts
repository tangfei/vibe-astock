import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { SNAPSHOT_SCHEMA, listSnapshots, readSnapshot, resetSnapshotMemory, snapshotKey, snapshotUsable, writeSnapshot, type Snapshot } from "../src/snapshot.ts";
import { closeStore, openStore } from "../src/persist/db.ts";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vra-snap-"));
const ok = () => true;
const META = { endpoint: "fetch_quote", symbol: "300308" };

/** 每个测试自己的数据根:库跟着数据根走(state.db),收摊时关库再删目录(Windows 上句柄不关删不掉) */
function rooted(t: { after(fn: () => void | Promise<void>): void }): { ctx: { dataRoot: string }; root: string } {
  const root = tmp();
  const ctx = { dataRoot: root };
  t.after(async () => {
    resetSnapshotMemory();
    await closeStore(ctx).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { ctx, root };
}

/** 直接改库里的 payload(测「手改坏的快照」用:入库后什么坏形状都可能见到) */
async function corruptRow(ctx: { dataRoot: string }, key: string, payload: string): Promise<void> {
  await (await openStore(ctx)).run("UPDATE view_snapshots SET payload = ? WHERE key = ?", [payload, key]);
}

test("快照内存按数据根隔离，等价根路径仍使用同一份缓存", async (t) => {
  const a = rooted(t), b = rooted(t);
  resetSnapshotMemory();
  const k = snapshotKey("ep", "s");
  await writeSnapshot(a.ctx, k, META, { owner: "a" }, ok);
  assert.equal(await readSnapshot(b.ctx, k), null, "空 B 根不能读到 A 的内存快照");
  await writeSnapshot(b.ctx, k, META, { owner: "b" }, ok);
  assert.equal((await readSnapshot<{ owner: string }>(a.ctx, k))?.payload.owner, "a");
  assert.equal((await readSnapshot<{ owner: string }>({ dataRoot: path.join(a.root, "unused", "..") }, k))?.payload.owner, "a");
  assert.equal((await readSnapshot<{ owner: string }>(b.ctx, k))?.payload.owner, "b");
  resetSnapshotMemory();
  assert.equal((await readSnapshot<{ owner: string }>(b.ctx, k))?.payload.owner, "b");
  assert.equal((await readSnapshot<{ owner: string }>(a.ctx, k))?.payload.owner, "a", "库回填内存也必须隔离");
});

test("🔴 默认读上次的快照 —— 页面打开不该把依赖的端点全跑一遍(慢且费钱)", async (t) => {
  const { ctx } = rooted(t);
  resetSnapshotMemory();
  const k = snapshotKey("fetch_quote", "300308", { limit: 1 });
  assert.equal(await readSnapshot(ctx, k), null, "还没存过 → null,调用方去真取");
  await writeSnapshot(ctx, k, META, { v: 1 }, ok);
  resetSnapshotMemory(); // 清掉内存层,证明**跨重启**也在(库层)
  const hit = await readSnapshot<{ v: number }>(ctx, k);
  assert.equal(hit?.payload.v, 1);
  assert.ok(hit?.fetched_at, "必须带取数时刻 —— 拿旧数据不说是旧的等于骗人");
});

test("🔴 失败与空结果不写快照 —— 一次网络抖动被记住就再也不会自愈", async (t) => {
  const { ctx } = rooted(t);
  resetSnapshotMemory();
  const k = snapshotKey("fetch_quote", "300308");
  const valid = (p: { evidence: unknown[] }) => p.evidence.length > 0;
  assert.equal(await writeSnapshot(ctx, k, META, { evidence: [] }, valid), null, "空结果不该被写下来");
  assert.equal(await readSnapshot(ctx, k), null);
  assert.ok(await writeSnapshot(ctx, k, META, { evidence: [1] }, valid), "真取到了才写");
  assert.ok(await readSnapshot(ctx, k));
});

test("🔴 参数进键:同一端点取不同参数是不同的数据,不能共用一把键", () => {
  const a = snapshotKey("ep", "300308", { limit: 10 });
  const b = snapshotKey("ep", "300308", { limit: 20 });
  const c = snapshotKey("ep", "000001", { limit: 10 });
  assert.notEqual(a, b, "参数不同 → 不同键");
  assert.notEqual(a, c, "主体不同 → 不同键");
  // 键名顺序不该影响结果,否则 {a,b} 与 {b,a} 各存一份、互相看不见
  assert.equal(snapshotKey("ep", "s", { a: 1, b: 2 }), snapshotKey("ep", "s", { b: 2, a: 1 }));
  assert.match(a, /^ep-[0-9a-f]{12}$/, "前缀留可读端点名,便于人工翻目录");
});

test("结构版本变了旧快照自动作废(不会拿新代码读旧形状)", async (t) => {
  const { ctx } = rooted(t);
  resetSnapshotMemory();
  const k = snapshotKey("ep", "s");
  await writeSnapshot(ctx, k, META, { v: 1 }, ok);
  const d = JSON.parse(String((await (await openStore(ctx)).rows("SELECT payload FROM view_snapshots WHERE key = ?", [k]))[0]!.payload)) as { schema: number };
  d.schema = SNAPSHOT_SCHEMA + 1;
  await corruptRow(ctx, k, JSON.stringify(d));
  resetSnapshotMemory();
  assert.equal(await readSnapshot(ctx, k), null, "版本对不上就当没有,重新取");
});

test("手改坏的快照(库里的行 / 旧文件层的文件)不许当成数据用", async (t) => {
  const { ctx } = rooted(t);
  resetSnapshotMemory();
  const k = snapshotKey("ep", "s");
  await writeSnapshot(ctx, k, META, { v: 1 }, ok);
  for (const bad of ["{ 不是 JSON", "[]", '{"schema":1}']) {
    await corruptRow(ctx, k, bad);
    resetSnapshotMemory();
    assert.equal(await readSnapshot(ctx, k), null, `坏内容不该被当数据:${bad}`);
  }
  // 旧文件层的坏文件:导入时形状检查照样拦
  const c2 = rooted(t);
  const f = path.join(c2.root, "snapshots", `${k}.json`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "{ 不是 JSON");
  resetSnapshotMemory();
  assert.equal(await readSnapshot(c2.ctx, k), null, "文件层坏内容也不该被搬进来");
});

test("旧 .local/snapshots/ 文件一次性搬进库:搬完文件不再是来源", async (t) => {
  const { ctx, root } = rooted(t);
  resetSnapshotMemory();
  const k = snapshotKey("ep", "s");
  const f = path.join(root, "snapshots", `${k}.json`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ schema: SNAPSHOT_SCHEMA, key: k, endpoint: "ep", symbol: "s", fetched_at: new Date().toISOString(), payload: { v: 7 } }));
  const hit = await readSnapshot<{ v: number }>(ctx, k);
  assert.equal(hit?.payload.v, 7, "第一次读把旧文件搬进来");
  fs.rmSync(f);  // 文件没了
  resetSnapshotMemory();
  assert.equal((await readSnapshot<{ v: number }>(ctx, k))?.payload.v, 7, "库里有,不再依赖文件");
});

test("非法快照键拼不出目录穿越", async (t) => {
  const { ctx } = rooted(t);
  for (const k of ["../evil", "a/b", "/abs", "../../etc/passwd"]) {
    await assert.rejects(readSnapshot(ctx, k), /非法快照键/, `应拒 ${k}`);
    await assert.rejects(writeSnapshot(ctx, k, META, 1, ok), /非法快照键/, `应拒 ${k}`);
  }
  // ⚠️ `".."` **不在**拒绝之列,而且这是对的:拼上 `.json` 后是目录里一个叫 `...json` 的普通文件,
  //    不构成穿越。(文件层时代第一版把它列进去了 —— 是**预期写错**不是代码错,实测后改的测试。)
  assert.equal(await readSnapshot(ctx, ".."), null);
});

test("旧文件层是符号链接时不搬(第四轮审计 A3):外面的文件保持不变", async (t) => {
  const { ctx, root } = rooted(t);
  const outside = rooted(t).root;
  const k = snapshotKey("a", "s");
  const victimJson = JSON.stringify({ schema: SNAPSHOT_SCHEMA, key: k, endpoint: "a", symbol: "s", fetched_at: new Date().toISOString(), payload: { v: 666 } });
  // ① snapshots/ 整个是链接 → 导入不跟着链接读外面的文件。
  //    Windows 上没有开发者模式建不了文件 / 目录符号链接(EPERM),目录改用 junction(同样 lstat 出符号链接,免权限)
  const dirLink = path.join(root, "snapshots");
  fs.writeFileSync(path.join(outside, `${k}.json`), victimJson);
  let dirLinked = false;
  for (const type of process.platform === "win32" ? ["junction", "dir"] : ["dir", "junction"]) {
    try { fs.symlinkSync(outside, dirLink, type as "dir" | "junction"); dirLinked = true; break; } catch { /* 换下一种 */ }
  }
  if (dirLinked) {
    resetSnapshotMemory();
    assert.equal(await readSnapshot(ctx, k), null, "目录是链接:不搬");
    // ② 写快照走库,不碰文件层:链接目录外什么都不多
    assert.ok(await writeSnapshot(ctx, k, META, { v: 1 }, ok));
    assert.deepEqual(fs.readdirSync(outside).sort(), [`${k}.json`], "不该跟着链接写到数据目录外面");
  }
  // ③ 目录正常、叶子文件是链接:同样不搬;写库不碰受害文件(建不了文件链接的机器跳过这段)
  const c2 = rooted(t);
  fs.mkdirSync(path.join(c2.root, "snapshots"), { recursive: true });
  const victim = path.join(outside, "victim.json");
  fs.writeFileSync(victim, victimJson);
  const leaf = path.join(c2.root, "snapshots", `${k}.json`);
  let leafLinked = false;
  try { fs.symlinkSync(victim, leaf, "file"); leafLinked = true; } catch { /* 无权限建文件链接:跳过 */ }
  if (leafLinked) {
    resetSnapshotMemory();
    assert.equal(await readSnapshot(c2.ctx, k), null, "叶子文件是链接:不搬");
    assert.ok(await writeSnapshot(c2.ctx, k, META, { v: 1 }, ok), "写走库,照常成功");
    assert.equal(JSON.parse(fs.readFileSync(victim, "utf8")).payload.v, 666, "受害文件原样不动");
  }
});

test("列出快照:按时间倒序,带端点与取数时刻(界面要显示'这页的数据是什么时候的')", async (t) => {
  const { ctx } = rooted(t);
  resetSnapshotMemory();
  await writeSnapshot(ctx, snapshotKey("a", "s"), { endpoint: "a", symbol: "s" }, { v: 1 }, ok);
  await writeSnapshot(ctx, snapshotKey("b", "s"), { endpoint: "b", symbol: "s" }, { v: 2 }, ok);
  const list = await listSnapshots(ctx);
  assert.equal(list.length, 2);
  assert.ok(list.every((x) => x.fetched_at && x.endpoint));
  assert.ok(list[0]!.fetched_at >= list[1]!.fetched_at, "倒序");
  const empty = rooted(t);
  assert.deepEqual(await listSnapshots(empty.ctx), [], "没存过时返回空表,不抛错");
});

test("🔴 一致性策略:光有 refresh 布尔不够 —— MCP / 体检会被永久旧快照坑", () => {
  const fresh = { schema: 1, key: "k", endpoint: "e", symbol: "s", fetched_at: new Date().toISOString(), payload: 1 };
  const old = { ...fresh, fetched_at: new Date(Date.now() - 3600_000).toISOString() };

  // prefer_cache 不给上限 = 任意年代都收(界面默认:打开就是上次的)
  assert.equal(snapshotUsable(old, { mode: "prefer_cache" }), true);
  // 给了上限就按上限
  assert.equal(snapshotUsable(old, { mode: "prefer_cache", max_age_ms: 60_000 }), false);
  assert.equal(snapshotUsable(fresh, { mode: "prefer_cache", max_age_ms: 60_000 }), true);
  // fresh 一律不收 —— 体检的网络探针必须走这条,否则会把历史上的一次成功报成"当前网络健康"
  assert.equal(snapshotUsable(fresh, { mode: "fresh" }), false);
  // cache_only:有就用
  assert.equal(snapshotUsable(old, { mode: "cache_only" }), true);
  assert.equal(snapshotUsable(null, { mode: "cache_only" }), false);
});

test("🔴 端点声明的上限调用方放宽不了 —— 那是数据本身的性质,不是调用方的偏好", () => {
  const old = { schema: 1, key: "k", endpoint: "e", symbol: "s", fetched_at: new Date(Date.now() - 3600_000).toISOString(), payload: 1 };
  // 端点说"从不缓存"(0):调用方就算不给上限也不能用
  assert.equal(snapshotUsable(old, { mode: "prefer_cache" }, 0), false);
  // 端点说 5 分钟:调用方想放宽到 1 天也没用 —— 取两者更严的
  assert.equal(snapshotUsable(old, { mode: "prefer_cache", max_age_ms: 86_400_000 }, 300_000), false);
  // 反过来,调用方要求更严时按调用方的
  const recent = { ...old, fetched_at: new Date(Date.now() - 120_000).toISOString() };
  assert.equal(snapshotUsable(recent, { mode: "prefer_cache" }, 300_000), true);
  assert.equal(snapshotUsable(recent, { mode: "prefer_cache", max_age_ms: 60_000 }, 300_000), false);
});

test("🔴 快照键要**递归**规范化:嵌套对象键序不同是同一个查询,不能各存一份", () => {
  assert.equal(
    snapshotKey("ep", "s", { a: { x: 1, y: 2 }, b: [1, 2] }),
    snapshotKey("ep", "s", { b: [1, 2], a: { y: 2, x: 1 } }),
    "嵌套键序不该影响结果(第一版只排了第一层)",
  );
  // 数组顺序是语义的一部分,不能一起排掉
  assert.notEqual(snapshotKey("ep", "s", { a: [1, 2] }), snapshotKey("ep", "s", { a: [2, 1] }));
});

test("写快照返回的就是库里那份(调用方拿 fetched_at 覆盖结果时刻)", async (t) => {
  const { ctx } = rooted(t);
  resetSnapshotMemory();
  const k = snapshotKey("ep", "s");
  const snap: Snapshot<{ v: number }> | null = await writeSnapshot(ctx, k, META, { v: 3 }, ok);
  assert.ok(snap?.fetched_at);
  const hit = await readSnapshot<{ v: number }>(ctx, k);
  assert.equal(hit?.fetched_at, snap?.fetched_at);
  assert.equal(hit?.key, k);
  assert.equal(hit?.endpoint, META.endpoint);
});
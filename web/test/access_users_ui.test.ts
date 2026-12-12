import assert from "node:assert/strict";
import test from "node:test";
import { backend, type AccessMe, type BetaUserRow, type PageAccountRow, type RefreshLogRow } from "../src/verticals/finance/lib/backend.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

/**
 * 用户管理(2026-12-12,内测朋友进门用)两层:
 *  ① backend 客户端走对路径与方法(和 /access/* 路由对得上);
 *  ② AccessUsersPanel 渲染出来,用户看得到名字、角色、撤销状态、一次性邀请口令、页面账户、账本与失败原因。
 * 渲染测试只跑首屏(useEffect 不发请求),所以数据当 props 传 —— 见 helpers/render.ts 的口径。
 */

const user = (id: string, display_name: string, role: BetaUserRow["role"], extra: Partial<BetaUserRow> = {}): BetaUserRow =>
  ({ id, display_name, role, revoked: false, created_at: "2026-12-10T02:00:00Z", last_seen_at: null, ...extra });

const account = (id: string, username: string, role: PageAccountRow["role"], created = "2026-12-10T02:00:00Z"): PageAccountRow =>
  ({ id, username, role, created_at: created });

const rows = (...list: RefreshLogRow[]): RefreshLogRow[] => list;

test("用户管理后端契约:me / 列表 / 加人 / 撤销 / 改角色 / 刷新账本走对的路径与方法", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, users: [], rows: [], actor: "owner", role: "admin", user: {}, token: "t" }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    await backend.accessMe();
    await backend.accessUsers();
    await backend.accessAddUser("小明", "member");
    await backend.accessRevokeUser("u1");
    await backend.accessSetRole("u1", "admin");
    await backend.accessRefreshLog();
    await backend.accessAccounts();
    await backend.accessAddAccount("admin", "password123", "admin");
    await backend.accessRevokeAccount("a1");
  } finally { globalThis.fetch = orig; }
  assert.equal(calls[0]!.url, "/api/access/me");
  assert.equal(calls[1]!.url, "/api/access/users");
  assert.equal(calls[2]!.url, "/api/access/users", "加人是 POST /access/users");
  assert.equal(calls[2]!.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[2]!.init?.body)), { display_name: "小明", role: "member" });
  assert.equal(calls[3]!.url, "/api/access/users/u1/revoke");
  assert.equal(calls[3]!.init?.method, "POST");
  assert.equal(calls[4]!.url, "/api/access/users/u1/role");
  assert.equal(calls[4]!.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[4]!.init?.body)), { role: "admin" });
  assert.equal(calls[5]!.url, "/api/access/refresh-log?limit=50");
  assert.equal(calls[6]!.url, "/api/access/accounts", "页面账户名单");
  assert.equal(calls[7]!.url, "/api/access/accounts", "加账户是 POST /access/accounts");
  assert.equal(calls[7]!.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[7]!.init?.body)), { username: "admin", password: "password123", role: "admin" });
  assert.equal(calls[8]!.url, "/api/access/accounts/a1/revoke");
  assert.equal(calls[8]!.init?.method, "POST");
});

test("用户管理界面:名字、角色、已撤销、提权降权、一次性口令、页面账户、账本与失败原因都看得见", async () => {
  await withRenderer(async (r) => {
    const { AccessUsersPanel } = await r.load("/src/verticals/finance/components/AccessUsers.tsx");
    const me: AccessMe = { actor: "owner", role: "admin" };
    const base = {
      me,
      users: [
        user("u1", "小明", "member"),
        user("u2", "老张", "admin"),
        user("u3", "小红", "member", { revoked: true, last_seen_at: "2026-12-11T09:30:00Z" }),
      ],
      loading: false,
      error: "",
      rows: rows({ id: "r1", actor: "小明", endpoint: "cn_spot", outcome: "ok", created_at: "2026-12-11T09:31:00Z" },
        { id: "r2", actor: "schedule", endpoint: "close_digest", outcome: "failed", created_at: "2026-12-11T07:05:00Z" }),
      newToken: null,
      busy: false,
      onAdd: () => {}, onRevoke: () => {}, onSetRole: () => {}, onCloseToken: () => {}, onRefresh: () => {},
      accounts: [account("a1", "admin", "admin"), account("a2", "xiaoming", "member")],
      accountsLoading: false,
      onAddAccount: () => {}, onRevokeAccount: () => {},
    };
    const text = textOf(r.html(AccessUsersPanel, base));
    for (const t of ["用户管理", "当前身份:owner · 管理员", "小明", "老张", "小红", "管理员", "普通用户", "已撤销", "在用",
      "提为管理员", "降为普通用户", "撤销", "还没用过", "刷新账本", "cn_spot", "成功", "失败", "schedule"]) {
      assert.ok(text.includes(t), `应看得见「${t}」`);
    }
    // 已撤销的行不再给操作(撤销是幂等的,界面不让人白点)
    const revokedTail = text.slice(text.indexOf("小红"), text.indexOf("刷新账本"));
    assert.ok(!/再按一次撤销|提为管理员|降为普通用户/.test(revokedTail), "撤销了的行不给角色 / 撤销按钮");

    // 页面账户:名单、角色、加入时间、添加表单与撤销按钮都在(2026-12-12 起用户名 + 密码登录)
    for (const t of ["页面账户", "添加账户", "用户名", "密码", "admin", "xiaoming", "撤销"]) {
      assert.ok(text.includes(t), `账户区应看得见「${t}」`);
    }
    assert.ok(r.html(AccessUsersPanel, base).includes("字母、数字、_ . -"), "用户名输入框的占位提示写着字符集");
    // 页面账户区 → 刷新账本 details(卡片说明里也提了「刷新账本」,取最后一次出现)
    const acctTail = text.slice(text.indexOf("页面账户"), text.lastIndexOf("刷新账本"));
    assert.ok(acctTail.includes("撤销"), "账户行给撤销按钮(按两次才生效,首屏是「撤销」)");
    // 空名单 / 正在读 —— 两种都不是「看起来没人」
    assert.ok(textOf(r.html(AccessUsersPanel, { ...base, accounts: [] })).includes("还没有页面账户"));
    assert.ok(textOf(r.html(AccessUsersPanel, { ...base, accounts: [], accountsLoading: true })).includes("正在读页面账户"));

    // 一次性邀请口令:明说只显示这一次
    const withToken = textOf(r.html(AccessUsersPanel, { ...base, newToken: { name: "小明", role: "member", token: "abcDEF123456" } }));
    for (const t of ["「小明」(普通用户)", "只显示这一次", "abcDEF123456", "贴进登录页", "撤销后最多 30 秒内失效"]) {
      assert.ok(withToken.includes(t), `口令框应看得见「${t}」`);
    }

    // 加载中 / 空列表 / 失败原因 —— 三种都不是「看起来没人」
    assert.ok(textOf(r.html(AccessUsersPanel, { ...base, users: [], loading: true })).includes("正在读用户列表"));
    assert.ok(textOf(r.html(AccessUsersPanel, { ...base, users: [] })).includes("还没有内测用户"));
    const broken = textOf(r.html(AccessUsersPanel, { ...base, error: "连接不到编排器 API", users: [], loading: false }));
    assert.ok(broken.includes("连接不到编排器 API") && broken.includes("重试"), "失败写原因,给重试");
  });
});
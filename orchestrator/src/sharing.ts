import { randomBytes } from "node:crypto";
import { openStore } from "./persist/db.ts";
import type { UserIdentity } from "./user_space.ts";

export interface SharedItem { id: string; owner_id: string; owner_name: string; title: string; body: string; audience: string[]; created_at: string }
type Ctx = { dataRoot: string };
const decode = (r: Record<string, unknown>): SharedItem => ({ id: String(r.id), owner_id: String(r.owner_id), owner_name: String(r.owner_name), title: String(r.title), body: String(r.body), audience: JSON.parse(String(r.audience)), created_at: String(r.created_at) });

export async function listShared(ctx: Ctx, me: UserIdentity): Promise<SharedItem[]> {
  const rows = await (await openStore(ctx)).rows("SELECT * FROM shared_items ORDER BY created_at DESC");
  return rows.map(decode).filter((r) => r.owner_id === me.id || r.audience.includes("*") || r.audience.includes(me.id));
}

export async function publishShared(ctx: Ctx, me: UserIdentity, input: { title: string; body: string; audience: string[] }): Promise<SharedItem> {
  if (!input.title?.trim() || input.title.length > 160 || typeof input.body !== "string" || input.body.length > 100000) throw new Error("标题最多 160 字，正文最多 10 万字");
  if (!Array.isArray(input.audience) || !input.audience.length || input.audience.length > 100 || input.audience.some((x) => typeof x !== "string" || (x !== "*" && !/^[a-f0-9]{16}$/.test(x)))) throw new Error("请选择共享范围");
  const store = await openStore(ctx);
  const users = await store.rows("SELECT id FROM page_accounts WHERE disabled = 0");
  const valid = new Set(users.map((r) => String(r.id)));
  if (input.audience.some((id) => id !== "*" && !valid.has(id))) throw new Error("接收账户不存在或已停用");
  const item: SharedItem = { id: randomBytes(12).toString("hex"), owner_id: me.id, owner_name: me.actor, title: input.title.trim(), body: input.body, audience: [...new Set(input.audience)], created_at: new Date().toISOString() };
  await store.run("INSERT INTO shared_items (id,owner_id,owner_name,title,body,audience,created_at) VALUES (?,?,?,?,?,?,?)", [item.id, item.owner_id, item.owner_name, item.title, item.body, JSON.stringify(item.audience), item.created_at]);
  return item;
}

export async function revokeShared(ctx: Ctx, me: UserIdentity, id: string): Promise<void> {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error("共享编号无效");
  const store = await openStore(ctx);
  const row = (await store.rows("SELECT owner_id FROM shared_items WHERE id = ?", [id]))[0];
  if (!row || (row.owner_id !== me.id && me.role !== "admin")) throw new Error("只能撤回自己发布的内容");
  await store.run("DELETE FROM shared_items WHERE id = ?", [id]);
}

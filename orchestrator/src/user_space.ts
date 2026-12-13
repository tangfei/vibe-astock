import { ServiceError, safePath, type ServiceContext } from "./service.ts";
import { findPageAccountByUsername, listPageAccounts } from "./persist/page_accounts.ts";
import { openStore } from "./persist/db.ts";

export interface UserIdentity { id: string; actor: string; role: "admin" | "member"; legacy: boolean }

/** Stable IDs, never display names or roles, determine ownership. */
export async function userSpace(base: ServiceContext, actor: string): Promise<{ ctx: ServiceContext; identity: UserIdentity }> {
  if (actor === "owner") return { ctx: base, identity: { id: "owner", actor, role: "admin", legacy: true } };
  const account = await findPageAccountByUsername(base, actor);
  if (!account || account.disabled) throw new ServiceError("unauthorized", "账户不存在或已停用，请重新登录");
  const store = await openStore(base);
  let legacyId = await store.get("system.legacy-account");
  if (!legacyId) {
    const accounts = await listPageAccounts(base);
    const first = accounts.find((a) => a.username === "admin" && a.role === "admin") ?? accounts.find((a) => a.role === "admin");
    // INSERT once: concurrent first requests must agree on the owner.
    if (first) await store.run("INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO NOTHING", ["system.legacy-account", first.id, new Date().toISOString()]);
    legacyId = await store.get("system.legacy-account");
  }
  const legacy = account.id === legacyId;
  const root = legacy ? base.dataRoot : safePath(base, "users", account.id);
  return { ctx: { ...base, dataRoot: root }, identity: { id: account.id, actor: account.username, role: account.role, legacy } };
}

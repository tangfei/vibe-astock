import { ledgerList, ledgerRemove, ledgerUpsert, ServiceError, type ServiceContext } from "../service.ts";

const WATCH = "watch";
const GROUP = "watch_group";
const LEGACY_PREFIX = "tag:";

function readWorkspace(ctx: ServiceContext) {
  const records = ledgerList(ctx, WATCH)[WATCH] ?? [];
  const savedGroups = ledgerList(ctx, GROUP)[GROUP] ?? [];
  const groups = savedGroups.map((group) => ({ id: group.id, name: String(group.name), legacy: false }));
  const tags = new Map<string, string>();
  for (const row of records) {
    if (typeof row.group_id !== "string" && typeof row.tag === "string" && row.tag.trim()) {
      tags.set(`${LEGACY_PREFIX}${row.tag}`, row.tag);
    }
  }
  groups.push(...Array.from(tags, ([id, name]) => ({ id, name, legacy: true })));
  const groupIds = new Set(groups.map((group) => group.id));
  const seen = new Set<string>();
  const rows = records.flatMap((row) => {
    const symbol = String(row.symbol);
    if (seen.has(symbol)) return [];
    seen.add(symbol);
    const groupId = typeof row.group_id === "string" ? row.group_id : `${LEGACY_PREFIX}${row.tag ?? ""}`;
    return [{ symbol, groupId: groupIds.has(groupId) ? groupId : null }];
  });
  return { records, savedGroups, groups, rows };
}

export async function watchWorkspace(ctx: ServiceContext) {
  const { groups, rows } = readWorkspace(ctx);
  return { groups, rows };
}

/** Mutations use the signed account's ledger and read its latest records before writing. */
export async function watchWorkspaceAct(ctx: ServiceContext, body: Record<string, unknown>) {
  const { records, savedGroups, groups } = readWorkspace(ctx);
  const group = groups.find((g) => g.id === body.groupId);
  if (body.action === "create_group" || body.action === "rename_group") {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 40 || name === "全部" || name === "未分组") {
      throw new ServiceError("bad_request", "请输入 1 至 40 个字符的分组名，避开「全部」和「未分组」");
    }
    const id = body.action === "rename_group" ? savedGroups.find((g) => g.id === body.groupId)?.id : undefined;
    if (body.action === "rename_group" && !id) throw new ServiceError("not_found", "这个分组已不存在");
    if (groups.some((g) => g.id !== id && g.name.toLowerCase() === name.toLowerCase())) {
      throw new ServiceError("bad_request", "已存在同名分组");
    }
    ledgerUpsert(ctx, { kind: GROUP, record: id ? { id, name } : { name } });
  } else if (body.action === "delete_group") {
    if (!group || group.legacy) throw new ServiceError("not_found", "这个分组已不存在");
    // Missing group IDs resolve to the virtual ungrouped section. Stock records stay intact.
    ledgerRemove(ctx, { kind: GROUP, id: group.id });
  } else if (body.action === "add" || body.action === "move") {
    if (typeof body.symbol !== "string" || !body.symbol) throw new ServiceError("bad_request", "请提供证券代码");
    if (body.groupId != null && !group) throw new ServiceError("not_found", "这个分组已不存在");
    const prior = records.find((row) => row.symbol === body.symbol);
    if (body.action === "move" && !prior) throw new ServiceError("not_found", "这只股票已从自选中移除");
    const assignment = group?.legacy ? { tag: group.name } : { group_id: group?.id ?? "" };
    if (!prior) {
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : "";
      ledgerUpsert(ctx, { kind: WATCH, record: { symbol: body.symbol, ...(name ? { name } : {}), ...assignment } });
    } else if (body.action === "move") {
      const record = { ...prior };
      delete record.group_id;
      delete record.tag;
      Object.assign(record, assignment);
      ledgerUpsert(ctx, { kind: WATCH, record });
    }
  } else if (body.action === "remove") {
    for (const row of records.filter((r) => r.symbol === body.symbol)) {
      ledgerRemove(ctx, { kind: WATCH, id: row.id });
    }
  } else if (body.action === "fill_name") {
    const prior = records.find((row) => row.id === body.id);
    if (prior && !prior.name && typeof body.name === "string" && body.name.trim()) {
      ledgerUpsert(ctx, { kind: WATCH, record: { ...prior, name: body.name.trim().slice(0, 40) } });
    }
    return { ok: true };
  } else {
    throw new ServiceError("bad_request", "未知自选操作");
  }
  return watchWorkspace(ctx);
}

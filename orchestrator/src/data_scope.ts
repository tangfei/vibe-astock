import path from "node:path";

export function installationDataRoot(dataRoot: string): string {
  const root = path.resolve(dataRoot);
  return /^[a-f0-9]{16}$/.test(path.basename(root)) && path.basename(path.dirname(root)) === "users"
    ? path.dirname(path.dirname(root)) : root;
}

export function privateStoreSchema(dataRoot: string): string | null {
  return installationDataRoot(dataRoot) === path.resolve(dataRoot) ? null
    : `user_${path.basename(path.resolve(dataRoot))}`;
}

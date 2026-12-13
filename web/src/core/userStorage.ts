/** Browser caches follow the same stable space ID as server-side content. */
export function scopedStorage(storage: Storage, id: string, legacy = false): Storage {
  const prefix = `vra.user.${id}.`;
  const keys = () => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => k !== null && k.startsWith(prefix));
  return {
    get length() { return keys().length; },
    key(i: number) { return keys()[i]?.slice(prefix.length) ?? null; },
    getItem(key: string) { return storage.getItem(prefix + key) ?? (legacy && !key.startsWith("vra.user.") ? storage.getItem(key) : null); },
    setItem(key: string, value: string) { storage.setItem(prefix + key, value); },
    removeItem(key: string) { storage.removeItem(prefix + key); if (legacy) storage.removeItem(key); },
    clear() { for (const key of keys()) storage.removeItem(key); },
  };
}

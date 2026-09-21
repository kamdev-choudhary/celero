import type { PersistedCache, QueryPersister } from "./types.js";

/** A `Storage`-shaped object. `localStorage` and `sessionStorage` both fit. */
export interface SyncStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Persists the query cache into a synchronous web storage.
 *
 * Every access is guarded: storage throws in private mode, when the quota is
 * exceeded, and when site data is blocked — none of which should break the app.
 */
export function storagePersister(
  storage: SyncStorage,
  key = "celero-query-cache",
): QueryPersister {
  return {
    load() {
      try {
        const raw = storage.getItem(key);
        return raw ? (JSON.parse(raw) as PersistedCache) : undefined;
      } catch {
        return undefined;
      }
    },
    save(cache) {
      try {
        storage.setItem(key, JSON.stringify(cache));
      } catch {
        // Quota exceeded or storage blocked; the in-memory cache is unaffected.
      }
    },
    remove() {
      try {
        storage.removeItem(key);
      } catch {
        // Nothing to do.
      }
    },
  };
}

import type { CacheEntry, CacheStore } from "../types.js";

/** Methods cached by default. Only safe, side-effect-free ones. */
export const DEFAULT_CACHE_METHODS: ReadonlyArray<string> = ["GET", "HEAD"];

/**
 * An in-memory store with LRU eviction.
 *
 * Suitable for a browser tab or a single server process. Swap in your own
 * {@link CacheStore} to persist across reloads or share between instances.
 */
export class MemoryCacheStore implements CacheStore {
  readonly #entries = new Map<string, CacheEntry>();
  readonly #maxEntries: number;

  constructor(maxEntries = 500) {
    this.#maxEntries = Math.max(1, maxEntries);
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: string): CacheEntry | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;

    // Re-insert to mark as recently used.
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry;
  }

  set(key: string, entry: CacheEntry): void {
    this.#entries.delete(key);
    this.#entries.set(key, entry);

    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next();
      if (oldest.done) break;
      this.#entries.delete(oldest.value);
    }
  }

  delete(key: string): void {
    this.#entries.delete(key);
  }

  clear(): void {
    this.#entries.clear();
  }

  /** Every key currently held. Used to resolve invalidation predicates. */
  keys(): string[] {
    return [...this.#entries.keys()];
  }
}

const NO_STORE = /(?:^|,)\s*(?:no-store|private)\s*(?:,|$)/i;
const NO_CACHE = /(?:^|,)\s*no-cache\s*(?:,|$)/i;

/** Reads `max-age` / `s-maxage` from a `Cache-Control` header, in ms. */
export function parseMaxAge(cacheControl: string | null): number | undefined {
  if (!cacheControl) return undefined;

  const match = /(?:^|,)\s*s-maxage\s*=\s*(\d+)/i.exec(cacheControl)
    ?? /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cacheControl);
  if (!match?.[1]) return undefined;

  return Number(match[1]) * 1000;
}

/** Reads `stale-while-revalidate` from a `Cache-Control` header, in ms. */
export function parseStaleWhileRevalidate(cacheControl: string | null): number | undefined {
  if (!cacheControl) return undefined;
  const match = /(?:^|,)\s*stale-while-revalidate\s*=\s*(\d+)/i.exec(cacheControl);
  return match?.[1] ? Number(match[1]) * 1000 : undefined;
}

/** True when the response forbids storing it at all. */
export function isUncacheable(cacheControl: string | null): boolean {
  return cacheControl !== null && NO_STORE.test(cacheControl);
}

/** True when the response must be revalidated before every reuse. */
export function mustRevalidate(cacheControl: string | null): boolean {
  return cacheControl !== null && NO_CACHE.test(cacheControl);
}

/** Where an entry sits on the fresh / stale / expired scale. */
export type CacheFreshness = "fresh" | "stale" | "expired";

export function freshnessOf(entry: CacheEntry, now = Date.now()): CacheFreshness {
  if (now < entry.staleAt) return "fresh";
  if (now < entry.expiresAt) return "stale";
  return "expired";
}

/**
 * True when an expired entry is still worth a conditional request.
 *
 * A validator lets the server answer `304 Not Modified`, which is far cheaper
 * than resending the body.
 */
export function isRevalidatable(entry: CacheEntry): boolean {
  return Boolean(entry.etag ?? entry.lastModified);
}

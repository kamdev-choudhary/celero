import { describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import {
  MemoryCacheStore,
  freshnessOf,
  isUncacheable,
  mustRevalidate,
  parseMaxAge,
  parseStaleWhileRevalidate,
} from "../src/core/cache.js";
import type { CacheEntry, CacheStore } from "../src/types.js";
import { jsonResponse, mockFetch } from "./helpers.js";

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

function entryAt(staleAt: number, expiresAt: number): CacheEntry {
  return {
    data: {},
    status: 200,
    statusText: "OK",
    headers: [],
    url: "https://api.test/x",
    storedAt: 0,
    staleAt,
    expiresAt,
  };
}

describe("Cache-Control parsing", () => {
  it("reads max-age", () => {
    expect(parseMaxAge("max-age=60")).toBe(60_000);
    expect(parseMaxAge("public, max-age=30")).toBe(30_000);
    expect(parseMaxAge(null)).toBeUndefined();
    expect(parseMaxAge("no-cache")).toBeUndefined();
  });

  it("prefers s-maxage over max-age", () => {
    expect(parseMaxAge("max-age=10, s-maxage=60")).toBe(60_000);
  });

  it("reads stale-while-revalidate", () => {
    expect(parseStaleWhileRevalidate("max-age=10, stale-while-revalidate=30")).toBe(30_000);
    expect(parseStaleWhileRevalidate("max-age=10")).toBeUndefined();
  });

  it("detects no-store and private", () => {
    expect(isUncacheable("no-store")).toBe(true);
    expect(isUncacheable("private, max-age=60")).toBe(true);
    expect(isUncacheable("public, max-age=60")).toBe(false);
  });

  it("detects no-cache", () => {
    expect(mustRevalidate("no-cache")).toBe(true);
    expect(mustRevalidate("max-age=60")).toBe(false);
  });
});

describe("freshnessOf", () => {
  it("classifies fresh, stale and expired", () => {
    const entry = entryAt(100, 200);
    expect(freshnessOf(entry, 50)).toBe("fresh");
    expect(freshnessOf(entry, 150)).toBe("stale");
    expect(freshnessOf(entry, 250)).toBe("expired");
  });
});

describe("MemoryCacheStore", () => {
  it("stores and retrieves entries", () => {
    const store = new MemoryCacheStore();
    const entry = entryAt(1, 2);
    store.set("k", entry);
    expect(store.get("k")).toBe(entry);
  });

  it("evicts the least recently used entry past its limit", () => {
    const store = new MemoryCacheStore(2);
    store.set("a", entryAt(1, 2));
    store.set("b", entryAt(1, 2));
    store.get("a"); // 'a' is now the most recent
    store.set("c", entryAt(1, 2));

    expect(store.get("b")).toBeUndefined();
    expect(store.get("a")).toBeDefined();
    expect(store.get("c")).toBeDefined();
  });

  it("clears and enumerates", () => {
    const store = new MemoryCacheStore();
    store.set("a", entryAt(1, 2));
    expect(store.keys()).toEqual(["a"]);
    store.clear();
    expect(store.size).toBe(0);
  });
});

describe("cache integration", () => {
  it("serves a fresh entry without hitting the network", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1 }));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 1000 });

    const first = await api.get("/users/1");
    const second = await api.get("/users/1");

    expect(fetch.calls).toHaveLength(1);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.data).toEqual({ id: 1 });
  });

  it("refetches once the entry expires", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1 }), jsonResponse({ id: 2 }));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 1 } });

    await api.get("/users/1");
    await tick(20);
    const second = await api.get("/users/1");

    expect(fetch.calls).toHaveLength(2);
    expect(second.data).toEqual({ id: 2 });
  });

  it("does not cache POST", async () => {
    const fetch = mockFetch(jsonResponse({ ok: true }));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 1000 });

    await api.post("/orders", { x: 1 });
    await api.post("/orders", { x: 1 });

    expect(fetch.calls).toHaveLength(2);
  });

  it("does not share entries between different auth headers", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1 }), jsonResponse({ id: 2 }));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 1000 });

    const alice = await api.get("/me", { headers: { authorization: "Bearer alice" } });
    const bob = await api.get("/me", { headers: { authorization: "Bearer bob" } });

    expect(fetch.calls).toHaveLength(2);
    expect(alice.data).toEqual({ id: 1 });
    expect(bob.data).toEqual({ id: 2 });
  });

  it("serves stale content while revalidating in the background", async () => {
    const fetch = mockFetch(jsonResponse({ v: 1 }), jsonResponse({ v: 2 }));
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      responseCache: { ttl: 1, staleWhileRevalidate: 10_000 },
    });

    await api.get("/feed");
    await tick(20);

    const stale = await api.get("/feed");
    expect(stale.data).toEqual({ v: 1 }); // served immediately from cache
    expect(stale.cached).toBe(true);

    await tick(); // let the background refresh land
    expect(fetch.calls).toHaveLength(2);

    // The cache now holds the refreshed body. (This read may itself kick off
    // another background refresh, since ttl is only 5ms — that is by design.)
    const refreshed = await api.get("/feed");
    expect(refreshed.data).toEqual({ v: 2 });
    expect(refreshed.cached).toBe(true);
  });

  it("honours max-age from the response", async () => {
    const fetch = mockFetch(
      jsonResponse({ id: 1 }, { headers: { "cache-control": "max-age=60" } }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 0 } });

    await api.get("/cfg");
    const second = await api.get("/cfg");

    expect(fetch.calls).toHaveLength(1);
    expect(second.cached).toBe(true);
  });

  it("never stores a no-store response", async () => {
    const fetch = mockFetch(
      jsonResponse({ secret: true }, { headers: { "cache-control": "no-store" } }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 10_000 });

    await api.get("/secret");
    await api.get("/secret");

    expect(fetch.calls).toHaveLength(2);
  });

  it("revalidates with If-None-Match and reuses the body on 304", async () => {
    const fetch = mockFetch(
      jsonResponse({ id: 1 }, { headers: { etag: 'W/"v1"' } }),
      new Response(null, { status: 304 }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 0 } });

    const first = await api.get("/users/1");
    const second = await api.get("/users/1");

    expect(fetch.calls).toHaveLength(2);
    expect(
      (fetch.calls[1]!.init.headers as Record<string, string>)["if-none-match"],
    ).toBe('W/"v1"');
    expect(first.data).toEqual({ id: 1 });
    expect(second.data).toEqual({ id: 1 }); // body reused, not resent
    expect(second.cached).toBe(true);
  });

  it("replaces the entry when revalidation returns fresh content", async () => {
    const fetch = mockFetch(
      jsonResponse({ id: 1 }, { headers: { etag: 'W/"v1"' } }),
      jsonResponse({ id: 2 }, { headers: { etag: 'W/"v2"' } }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 0 } });

    await api.get("/users/1");
    const second = await api.get("/users/1");

    expect(second.data).toEqual({ id: 2 });
    expect(second.cached).toBe(false);
  });

  it("applies a 304's Cache-Control to the renewed entry (RFC 9111 §4.3.4)", async () => {
    const fetch = mockFetch(
      jsonResponse({ id: 1 }, { headers: { etag: '"v1"', "cache-control": "max-age=0" } }),
      new Response(null, { status: 304, headers: { etag: '"v1"', "cache-control": "max-age=60" } }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 0 } });

    await api.get("/users/1");
    await api.get("/users/1"); // revalidates; the 304 grants a minute
    const third = await api.get("/users/1");

    expect(fetch.calls).toHaveLength(2);
    expect(third.cached).toBe(true);
    expect(third.headers.get("cache-control")).toBe("max-age=60");
  });

  it("adopts a validator rotated by a 304", async () => {
    const fetch = mockFetch(
      jsonResponse({ id: 1 }, { headers: { etag: '"v1"' } }),
      new Response(null, { status: 304, headers: { etag: '"v2"' } }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 0 } });

    await api.get("/users/1");
    await api.get("/users/1");
    await api.get("/users/1");

    expect(
      (fetch.calls[2]!.init.headers as Record<string, string>)["if-none-match"],
    ).toBe('"v2"');
  });

  it("serves the held body but drops the entry when a 304 says no-store", async () => {
    const fetch = mockFetch(
      jsonResponse({ id: 1 }, { headers: { etag: '"v1"' } }),
      new Response(null, { status: 304, headers: { "cache-control": "no-store" } }),
      jsonResponse({ id: 2 }),
    );
    const store = new MemoryCacheStore();
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 0, store } });

    await api.get("/users/1");
    const second = await api.get("/users/1");

    expect(second.data).toEqual({ id: 1 });
    expect(store.size).toBe(0);
  });

  it("sends If-Modified-Since when there is no ETag", async () => {
    const lastModified = "Mon, 01 Jan 2024 00:00:00 GMT";
    const fetch = mockFetch(
      jsonResponse({ id: 1 }, { headers: { "last-modified": lastModified } }),
      new Response(null, { status: 304 }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: { ttl: 0 } });

    await api.get("/doc");
    await api.get("/doc");

    expect(
      (fetch.calls[1]!.init.headers as Record<string, string>)["if-modified-since"],
    ).toBe(lastModified);
  });

  it("invalidates a single URL", async () => {
    const fetch = mockFetch(jsonResponse({ v: 1 }), jsonResponse({ v: 2 }));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 10_000 });

    await api.get("/users/1");
    await api.cache.invalidate("/users/1");
    const after = await api.get("/users/1");

    expect(fetch.calls).toHaveLength(2);
    expect(after.data).toEqual({ v: 2 });
  });

  it("invalidating by URL skips entries stored under a custom, non-JSON key", async () => {
    const fetch = mockFetch(jsonResponse({ v: 1 }), jsonResponse({ v: 2 }));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 10_000 });

    await api.get("/custom", { responseCache: { ttl: 10_000, key: () => "custom:1" } });
    await api.get("/users/1");
    await expect(api.cache.invalidate("/users/1")).resolves.toBeUndefined();

    await api.get("/users/1");
    expect(fetch.calls).toHaveLength(3);
  });

  it("invalidates by predicate", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 10_000 });

    await api.get("/users/1");
    await api.get("/posts/1");
    await api.cache.invalidate((key) => key.includes("/users/"));

    await api.get("/users/1"); // refetched
    await api.get("/posts/1"); // still cached

    expect(fetch.calls).toHaveLength(3);
  });

  it("clear() empties the cache", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 10_000 });

    await api.get("/a");
    await api.cache.clear();
    await api.get("/a");

    expect(fetch.calls).toHaveLength(2);
  });

  it("is off by default", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.test", fetch });

    await api.get("/a");
    await api.get("/a");

    expect(fetch.calls).toHaveLength(2);
  });

  it("accepts a custom store", async () => {
    const store = new MemoryCacheStore();
    const fetch = mockFetch(jsonResponse({ id: 1 }));
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      responseCache: { ttl: 1000, store },
    });

    await api.get("/users/1");

    expect(store.size).toBe(1);
  });

  it("works with an async store", async () => {
    // Mirrors the localStorage/IndexedDB store shown in docs/recipes.md.
    const backing = new Map<string, string>();
    const asyncStore: CacheStore = {
      get: async (key) => {
        const raw = backing.get(key);
        return raw ? (JSON.parse(raw) as CacheEntry) : undefined;
      },
      set: async (key, entry) => void backing.set(key, JSON.stringify(entry)),
      delete: async (key) => void backing.delete(key),
      clear: async () => backing.clear(),
      keys: async () => [...backing.keys()],
    };

    const fetch = mockFetch(jsonResponse({ id: 1 }));
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      responseCache: { ttl: 10_000, store: asyncStore },
    });

    await api.get("/users/1");
    const second = await api.get("/users/1");

    expect(fetch.calls).toHaveLength(1);
    expect(second.cached).toBe(true);
    expect(second.data).toEqual({ id: 1 });
  });

  it("reports a ConfigError when a store cannot enumerate keys", async () => {
    const store: CacheStore = {
      get: () => undefined,
      set: () => undefined,
      delete: () => undefined,
      clear: () => undefined,
    };
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      responseCache: { ttl: 1000, store },
    });

    await expect(api.cache.invalidate("/x")).rejects.toThrow(/does not implement keys/);
  });

  it("does not cache an error response", async () => {
    const fetch = mockFetch(jsonResponse({ message: "nope" }, { status: 500 }));
    const api = createClient({ baseURL: "https://api.test", fetch, responseCache: 10_000 });

    await api.get("/a").catch(() => undefined);
    await api.get("/a").catch(() => undefined);

    expect(fetch.calls).toHaveLength(2);
  });
});

describe("stale-while-revalidate refresh coalescing", () => {
  it("runs one background refresh however many callers hit the stale entry", async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ n: 1 }));
    const api = createClient({
      fetch: fetchImpl,
      baseURL: "https://api.test",
      responseCache: { ttl: 1, staleWhileRevalidate: 60_000 },
    });

    await api.get("/thing");
    await tick();

    await Promise.all([
      api.get("/thing"),
      api.get("/thing"),
      api.get("/thing"),
      api.get("/thing"),
    ]);
    await tick();

    // One priming request plus exactly one refresh, not one refresh per caller.
    expect(fetchImpl.calls).toHaveLength(2);
  });

  it("allows a later refresh once the previous one has settled", async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ n: 1 }));
    const api = createClient({
      fetch: fetchImpl,
      baseURL: "https://api.test",
      responseCache: { ttl: 1, staleWhileRevalidate: 60_000 },
    });

    await api.get("/thing");
    await tick();
    await api.get("/thing");
    await tick();
    await api.get("/thing");
    await tick();

    expect(fetchImpl.calls).toHaveLength(3);
  });
});

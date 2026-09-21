import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import { storagePersister } from "../src/query/persist.js";
import type { SyncStorage } from "../src/query/persist.js";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

describe("mutations", () => {
  it("runs and reports state", async () => {
    const qc = new QueryClient();
    const states: string[] = [];

    const m = qc.mutation<{ id: number }, Error, { name: string }>({
      mutationFn: async (vars) => ({ id: 1, ...vars }) as never,
    });
    m.subscribe((state) => states.push(state.status));

    const result = await m.mutate({ name: "Ada" });

    expect(result).toEqual({ id: 1, name: "Ada" });
    expect(states).toEqual(["pending", "success"]);
    expect(m.getState().isPending).toBe(false);
  });

  it("does not retry by default", async () => {
    let attempts = 0;
    const qc = new QueryClient();
    const m = qc.mutation({
      mutationFn: async () => { attempts += 1; throw new Error("boom"); },
    });

    await expect(m.mutate(undefined)).rejects.toThrow("boom");
    expect(attempts).toBe(1); // replaying a write is not safe
  });

  it("retries when explicitly told to", async () => {
    let attempts = 0;
    const qc = new QueryClient();
    const m = qc.mutation({
      mutationFn: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("flaky");
        return "ok";
      },
      retry: 3,
      retryDelay: 0,
    });

    expect(await m.mutate(undefined)).toBe("ok");
    expect(attempts).toBe(3);
  });

  it("fires the callbacks in order", async () => {
    const order: string[] = [];
    const qc = new QueryClient();
    const m = qc.mutation({
      mutationFn: async () => "data",
      onMutate: () => { order.push("onMutate"); return { ctx: 1 }; },
      onSuccess: () => { order.push("onSuccess"); },
      onSettled: () => { order.push("onSettled"); },
    });

    await m.mutate(undefined);
    expect(order).toEqual(["onMutate", "onSuccess", "onSettled"]);
  });

  it("passes the onMutate context to onError", async () => {
    let received: unknown;
    const qc = new QueryClient();
    const m = qc.mutation({
      mutationFn: async () => { throw new Error("nope"); },
      onMutate: () => ({ snapshot: "previous" }),
      onError: (_e, _v, context) => { received = context; },
    });

    await expect(m.mutate(undefined)).rejects.toThrow();
    expect(received).toEqual({ snapshot: "previous" });
  });

  it("can be cancelled", async () => {
    const qc = new QueryClient();
    const m = qc.mutation({
      mutationFn: (_vars, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });

    const pending = m.mutate(undefined);
    m.cancel();

    await expect(pending).rejects.toThrow("aborted");
  });

  it("resets to idle", async () => {
    const qc = new QueryClient();
    const m = qc.mutation({ mutationFn: async () => "x" });
    await m.mutate(undefined);

    m.reset();
    expect(m.getState().status).toBe("idle");
    expect(m.getState().data).toBeUndefined();
  });
});

describe("optimistic updates", () => {
  it("applies immediately and keeps the value on success", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["todo", 1], { id: 1, done: false });

    const m = qc.mutation<{ id: number; done: boolean }, Error, boolean, { previous: unknown }>({
      mutationFn: async (done) => {
        await tick();
        return { id: 1, done };
      },
      onMutate: (done) => {
        const previous = qc.getQueryData(["todo", 1]);
        qc.setQueryData(["todo", 1], { id: 1, done });
        return { previous };
      },
      onError: (_e, _v, context) => {
        qc.setQueryData(["todo", 1], context!.previous);
      },
    });

    const pending = m.mutate(true);
    // The UI already shows the new value, before the server has answered.
    expect(qc.getQueryData(["todo", 1])).toEqual({ id: 1, done: true });

    await pending;
    expect(qc.getQueryData(["todo", 1])).toEqual({ id: 1, done: true });
  });

  it("rolls back on failure", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["todo", 1], { id: 1, done: false });

    const m = qc.mutation<unknown, Error, boolean, { previous: unknown }>({
      mutationFn: async () => { await tick(); throw new Error("server said no"); },
      onMutate: (done) => {
        const previous = qc.getQueryData(["todo", 1]);
        qc.setQueryData(["todo", 1], { id: 1, done });
        return { previous };
      },
      onError: (_e, _v, context) => {
        qc.setQueryData(["todo", 1], context!.previous);
      },
    });

    const pending = m.mutate(true);
    expect(qc.getQueryData(["todo", 1])).toEqual({ id: 1, done: true });

    await expect(pending).rejects.toThrow("server said no");
    expect(qc.getQueryData(["todo", 1])).toEqual({ id: 1, done: false });
  });

  it("invalidates in onSettled so the server value wins", async () => {
    const fn = vi.fn(async () => ({ id: 1, done: true, from: "server" }));
    const qc = new QueryClient();

    qc.observe({ queryKey: ["todo", 1], queryFn: fn, staleTime: 10_000 }, () => {});
    await tick();
    fn.mockClear();

    const m = qc.mutation({
      mutationFn: async () => ({ ok: true }),
      onSettled: () => qc.invalidateQueries(["todo", 1]),
    });
    await m.mutate(undefined);

    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("infinite queries", () => {
  const pageFn = async ({ pageParam }: { pageParam: unknown }) => {
    const cursor = (pageParam as number) ?? 0;
    return { items: [cursor * 10, cursor * 10 + 1], nextCursor: cursor < 2 ? cursor + 1 : null };
  };

  const options = {
    queryKey: ["feed"],
    queryFn: pageFn,
    initialPageParam: 0,
    getNextPageParam: (last: { nextCursor: number | null }) => last.nextCursor,
  };

  it("loads the first page", async () => {
    const qc = new QueryClient();
    const data = await qc.infiniteQuery(options).fetch();

    expect(data.pages).toHaveLength(1);
    expect(data.pages[0]!.items).toEqual([0, 1]);
  });

  it("appends pages", async () => {
    const qc = new QueryClient();
    const feed = qc.infiniteQuery(options);
    await feed.fetch();
    await feed.fetchNextPage();
    const data = await feed.fetchNextPage();

    expect(data.pages).toHaveLength(3);
    expect(data.pages.flatMap((page) => page.items)).toEqual([0, 1, 10, 11, 20, 21]);
    expect(data.pageParams).toEqual([0, 1, 2]);
  });

  it("reports when pages run out", async () => {
    const qc = new QueryClient();
    const feed = qc.infiniteQuery(options);
    await feed.fetch();
    expect(feed.hasNextPage).toBe(true);

    await feed.fetchNextPage();
    await feed.fetchNextPage();

    expect(feed.hasNextPage).toBe(false);
  });

  it("stops fetching past the end", async () => {
    const qc = new QueryClient();
    const feed = qc.infiniteQuery(options);
    await feed.fetch();
    await feed.fetchNextPage();
    await feed.fetchNextPage();
    const data = await feed.fetchNextPage();

    expect(data.pages).toHaveLength(3);
  });

  it("caps retained pages with maxPages", async () => {
    const qc = new QueryClient();
    const feed = qc.infiniteQuery({ ...options, maxPages: 2 });

    await feed.fetch();
    await feed.fetchNextPage();
    const data = await feed.fetchNextPage();

    expect(data.pages).toHaveLength(2);
    expect(data.pages.flatMap((page) => page.items)).toEqual([10, 11, 20, 21]);
  });
});

describe("persistence", () => {
  function memoryStorage(): SyncStorage & { dump: Record<string, string> } {
    const dump: Record<string, string> = {};
    return {
      dump,
      getItem: (key) => dump[key] ?? null,
      setItem: (key, value) => { dump[key] = value; },
      removeItem: (key) => { delete dump[key]; },
    };
  }

  it("round-trips through dehydrate and hydrate", async () => {
    const source = new QueryClient();
    await source.fetchQuery({ queryKey: ["u", 1], queryFn: async () => ({ name: "Ada" }), staleTime: 10_000 });

    const restored = new QueryClient();
    restored.hydrate(source.dehydrate());

    expect(restored.getQueryData(["u", 1])).toEqual({ name: "Ada" });
  });

  it("persists and restores via a storage persister", async () => {
    const storage = memoryStorage();
    const persister = storagePersister(storage);

    const source = new QueryClient({ persister });
    await source.fetchQuery({ queryKey: ["cfg"], queryFn: async () => ({ theme: "dark" }), staleTime: 10_000 });
    await source.persist();

    expect(Object.keys(storage.dump)).toHaveLength(1);

    const restored = new QueryClient({ persister });
    await restored.restore();

    expect(restored.getQueryData(["cfg"])).toEqual({ theme: "dark" });
  });

  it("drops entries older than maxAge", async () => {
    const source = new QueryClient();
    await source.fetchQuery({ queryKey: ["old"], queryFn: async () => 1, staleTime: 10_000 });

    const cache = source.dehydrate();
    cache.entries[0]!.dataUpdatedAt = Date.now() - 60_000;

    const restored = new QueryClient();
    restored.hydrate(cache, 1000);

    expect(restored.getQueryData(["old"])).toBeUndefined();
  });

  it("ignores a cache written by a different version", () => {
    const qc = new QueryClient();
    qc.hydrate({ version: 999, savedAt: Date.now(), entries: [{ queryKey: ["x"], data: 1, dataUpdatedAt: Date.now() }] });

    expect(qc.getQueryData(["x"])).toBeUndefined();
  });

  it("survives a storage that throws", async () => {
    const hostile: SyncStorage = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("quota"); },
      removeItem: () => { throw new Error("blocked"); },
    };
    const qc = new QueryClient({ persister: storagePersister(hostile) });
    await qc.fetchQuery({ queryKey: ["a"], queryFn: async () => 1, staleTime: 1000 });

    // Private mode and exceeded quotas must not take the app down.
    await expect(qc.persist()).resolves.toBeUndefined();
    await expect(qc.restore()).resolves.toBeUndefined();
  });

  it("only persists successful queries", async () => {
    const qc = new QueryClient();
    await qc.fetchQuery({ queryKey: ["ok"], queryFn: async () => 1, staleTime: 1000 });
    await qc.fetchQuery({ queryKey: ["bad"], queryFn: async () => { throw new Error("x"); }, retry: false })
      .catch(() => undefined);

    const cache = qc.dehydrate();
    expect(cache.entries.map((e) => e.queryKey[0])).toEqual(["ok"]);
  });
});

describe("pagination edge cases", () => {
  it("treats an undefined first cursor as a real page, not the end", async () => {
    // The common cursor-API shape: the first request sends no cursor at all.
    const qc = new QueryClient();
    const calls: unknown[] = [];

    const options = {
      queryKey: ["cursor-feed"],
      queryFn: async ({ pageParam }: { pageParam: unknown }) => {
        calls.push(pageParam);
        return pageParam === undefined
          ? { items: [1, 2], next: "p2" }
          : { items: [3, 4], next: null };
      },
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last: { next: string | null }) => last.next,
    };

    const feed = qc.infiniteQuery(options);
    const first = await feed.fetch();
    expect(first.pages).toHaveLength(1);

    const second = await feed.fetchNextPage();
    expect(second.pages.flatMap((page) => page.items)).toEqual([1, 2, 3, 4]);
    expect(calls).toEqual([undefined, "p2"]);
    expect(feed.hasNextPage).toBe(false);
  });

  it("treats a null cursor as a real page too", async () => {
    const qc = new QueryClient();
    const options = {
      queryKey: ["null-cursor"],
      queryFn: async ({ pageParam }: { pageParam: unknown }) =>
        pageParam === null ? { items: ["a"], next: 2 } : { items: ["b"], next: null },
      initialPageParam: null as number | null,
      getNextPageParam: (last: { next: number | null }) => last.next,
    };

    const feed = qc.infiniteQuery(options);
    await feed.fetch();
    const data = await feed.fetchNextPage();

    expect(data.pages.flatMap((page) => page.items)).toEqual(["a", "b"]);
  });

  it("supports bidirectional paging", async () => {
    const qc = new QueryClient();
    const options = {
      queryKey: ["bidi"],
      queryFn: async ({ pageParam }: { pageParam: unknown }) => ({ page: pageParam as number }),
      initialPageParam: 5,
      getNextPageParam: (last: { page: number }) => (last.page < 7 ? last.page + 1 : null),
      getPreviousPageParam: (first: { page: number }) => (first.page > 3 ? first.page - 1 : null),
    };

    const feed = qc.infiniteQuery(options);
    await feed.fetch();
    await feed.fetchNextPage();
    const data = await feed.fetchPreviousPage();

    expect(data.pages.map((page) => page.page)).toEqual([4, 5, 6]);
    expect(feed.hasPreviousPage).toBe(true);
  });
});

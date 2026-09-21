import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import { hashKey, matchesPrefix } from "../src/query/keys.js";
import { focusManager, onlineManager } from "../src/query/focus.js";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

describe("query keys", () => {
  it("hashes object keys order-independently", () => {
    expect(hashKey(["u", { a: 1, b: 2 }])).toBe(hashKey(["u", { b: 2, a: 1 }]));
  });

  it("distinguishes different values", () => {
    expect(hashKey(["u", 1])).not.toBe(hashKey(["u", 2]));
    expect(hashKey(["u", "1"])).not.toBe(hashKey(["u", 1]));
  });

  it("ignores undefined members so optional params do not fork the cache", () => {
    expect(hashKey([{ a: 1, b: undefined }])).toBe(hashKey([{ a: 1 }]));
  });

  it("matches by prefix", () => {
    expect(matchesPrefix(["users", 1, "posts"], ["users"])).toBe(true);
    expect(matchesPrefix(["users", 1], ["users", 1])).toBe(true);
    expect(matchesPrefix(["users"], ["users", 1])).toBe(false);
    expect(matchesPrefix(["posts", 1], ["users"])).toBe(false);
  });
});

describe("fetching and caching", () => {
  it("fetches and caches", async () => {
    const fn = vi.fn(async () => ({ id: 1 }));
    const qc = new QueryClient();

    const first = await qc.fetchQuery({ key: ["u", 1], fn, staleTime: 1000 });
    const second = await qc.fetchQuery({ key: ["u", 1], fn, staleTime: 1000 });

    expect(fn).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it("refetches once stale", async () => {
    const fn = vi.fn(async () => ({ n: Math.random() }));
    const qc = new QueryClient();

    await qc.fetchQuery({ key: ["u"], fn, staleTime: 1 });
    await tick(10);
    await qc.fetchQuery({ key: ["u"], fn, staleTime: 1 });

    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("deduplicates concurrent fetches of the same key", async () => {
    let resolve!: (value: number) => void;
    const fn = vi.fn(() => new Promise<number>((r) => { resolve = r; }));
    const qc = new QueryClient();

    const all = Promise.all([
      qc.fetchQuery({ key: ["u"], fn }),
      qc.fetchQuery({ key: ["u"], fn }),
      qc.fetchQuery({ key: ["u"], fn }),
    ]);
    resolve(42);

    expect(await all).toEqual([42, 42, 42]);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("ensureQueryData returns cached data without calling the function", async () => {
    const fn = vi.fn(async () => "fresh");
    const qc = new QueryClient();
    qc.setQueryData(["u"], "cached");

    expect(await qc.ensureQueryData({ key: ["u"], fn })).toBe("cached");
    expect(fn).not.toHaveBeenCalled();
  });

  it("prefetch warms the cache and swallows errors", async () => {
    const qc = new QueryClient();
    await qc.prefetchQuery({ key: ["boom"], fn: async () => { throw new Error("nope"); }, retry: false });
    await qc.prefetchQuery({ key: ["ok"], fn: async () => 1, staleTime: 1000 });

    expect(qc.getQueryData(["ok"])).toBe(1);
  });

  it("retries a failing query then succeeds", async () => {
    let attempts = 0;
    const qc = new QueryClient();

    const data = await qc.fetchQuery({
      key: ["flaky"],
      fn: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("flaky");
        return "ok";
      },
      retry: 3,
      retryDelay: 0,
    });

    expect(attempts).toBe(3);
    expect(data).toBe("ok");
  });

  it("does not retry when retry is false", async () => {
    let attempts = 0;
    const qc = new QueryClient();

    await expect(
      qc.fetchQuery({
        key: ["x"],
        fn: async () => { attempts += 1; throw new Error("nope"); },
        retry: false,
      }),
    ).rejects.toThrow("nope");

    expect(attempts).toBe(1);
  });
});

describe("setQueryData and invalidation", () => {
  it("writes and reads data directly", () => {
    const qc = new QueryClient();
    qc.setQueryData(["u", 1], { name: "Ada" });
    expect(qc.getQueryData(["u", 1])).toEqual({ name: "Ada" });
  });

  it("supports functional updates", () => {
    const qc = new QueryClient();
    qc.setQueryData<{ n: number }>(["c"], { n: 1 });
    qc.setQueryData<{ n: number }>(["c"], (prev) => ({ n: (prev?.n ?? 0) + 1 }));
    expect(qc.getQueryData(["c"])).toEqual({ n: 2 });
  });

  it("invalidates by prefix", async () => {
    const fn = vi.fn(async () => 1);
    const qc = new QueryClient();

    await qc.fetchQuery({ key: ["users", 1], fn, staleTime: 10_000 });
    await qc.fetchQuery({ key: ["users", 2], fn, staleTime: 10_000 });
    await qc.fetchQuery({ key: ["posts", 1], fn, staleTime: 10_000 });
    fn.mockClear();

    await qc.invalidateQueries(["users"]);

    // Nothing is observing them, so they are marked stale rather than refetched.
    await qc.fetchQuery({ key: ["users", 1], fn, staleTime: 10_000 });
    await qc.fetchQuery({ key: ["posts", 1], fn, staleTime: 10_000 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("supports exact invalidation", async () => {
    const fn = vi.fn(async () => 1);
    const qc = new QueryClient();
    await qc.fetchQuery({ key: ["users", 1], fn, staleTime: 10_000 });
    await qc.fetchQuery({ key: ["users", 2], fn, staleTime: 10_000 });

    await qc.invalidateQueries({ key: ["users", 1], exact: true });
    fn.mockClear();

    await qc.fetchQuery({ key: ["users", 1], fn, staleTime: 10_000 });
    await qc.fetchQuery({ key: ["users", 2], fn, staleTime: 10_000 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("filters by predicate and staleness", async () => {
    const qc = new QueryClient();
    await qc.fetchQuery({ key: ["a"], fn: async () => 1, staleTime: 10_000 });
    await qc.fetchQuery({ key: ["b"], fn: async () => 2, staleTime: 0 });

    qc.removeQueries({ predicate: ({ key }) => key[0] === "a" });

    expect(qc.getQueryData(["a"])).toBeUndefined();
    expect(qc.getQueryData(["b"])).toBe(2);
  });

  it("removes and clears", async () => {
    const qc = new QueryClient();
    await qc.fetchQuery({ key: ["a"], fn: async () => 1 });
    expect(qc.size).toBe(1);

    qc.clear();
    expect(qc.size).toBe(0);
  });
});

describe("cancellation", () => {
  it("aborts the signal handed to the query function", async () => {
    let observed: AbortSignal | undefined;
    const qc = new QueryClient();

    const pending = qc.fetchQuery({
      key: ["slow"],
      fn: ({ signal }) =>
        new Promise((_, reject) => {
          observed = signal;
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      retry: false,
    });
    pending.catch(() => undefined);

    qc.cancelQueries(["slow"]);
    await tick();

    expect(observed?.aborted).toBe(true);
  });

  it("keeps cached data after cancelling", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["u"], "kept");

    qc.cancelQueries(["u"]);

    expect(qc.getQueryData(["u"])).toBe("kept");
  });
});

describe("garbage collection", () => {
  it("collects an unobserved query after gcTime", async () => {
    const qc = new QueryClient();
    const handle = qc.observe({ key: ["gc"], fn: async () => 1, gcTime: 10 }, () => {});
    await tick();

    expect(qc.size).toBe(1);
    handle.unsubscribe();
    await tick(30);

    expect(qc.size).toBe(0);
  });

  it("does not collect while still observed", async () => {
    const qc = new QueryClient();
    const a = qc.observe({ key: ["gc"], fn: async () => 1, gcTime: 10 }, () => {});
    const b = qc.observe({ key: ["gc"], fn: async () => 1, gcTime: 10 }, () => {});
    await tick();

    a.unsubscribe();
    await tick(30);
    expect(qc.size).toBe(1); // b is still watching

    b.unsubscribe();
    await tick(30);
    expect(qc.size).toBe(0);
  });
});

describe("observers", () => {
  it("publishes state transitions", async () => {
    const states: string[] = [];
    const qc = new QueryClient();

    qc.observe({ key: ["u"], fn: async () => "data" }, (state) => {
      states.push(`${state.status}:${state.fetchStatus}`);
    });
    await tick();

    expect(states).toContain("success:idle");
  });

  it("refetches active queries on invalidation", async () => {
    const fn = vi.fn(async () => Math.random());
    const qc = new QueryClient();

    qc.observe({ key: ["live"], fn, staleTime: 10_000 }, () => {});
    await tick();
    expect(fn).toHaveBeenCalledTimes(1);

    await qc.invalidateQueries(["live"]);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("keeps previous data while a new key loads", async () => {
    const qc = new QueryClient();
    const seen: Array<unknown> = [];

    const handle = qc.observe<{ page: number }>(
      { key: ["page", 1], fn: async () => ({ page: 1 }), keepPreviousData: true },
      (state) => seen.push(state.data),
    );
    await tick();

    handle.setOptions({
      key: ["page", 2],
      fn: async () => ({ page: 2 }),
      keepPreviousData: true,
    });

    // The old page stays visible instead of flashing empty.
    expect(seen.at(-1)).toEqual({ page: 1 });
    await tick();
    expect(handle.getState().data).toEqual({ page: 2 });
  });

  it("shows placeholderData before the first load", async () => {
    const qc = new QueryClient();
    const handle = qc.observe(
      { key: ["p"], fn: async () => "real", placeholderData: "placeholder" },
      () => {},
    );

    expect(handle.getState().data).toBe("placeholder");
    expect(handle.getState().isPlaceholder).toBe(true);

    await tick();
    expect(handle.getState().data).toBe("real");
    expect(handle.getState().isPlaceholder).toBe(false);
  });

  it("applies select", async () => {
    const qc = new QueryClient();
    const handle = qc.observe(
      {
        key: ["s"],
        fn: async () => ({ items: [1, 2, 3] }),
        select: (data) => (data as { items: number[] }).items.length,
      },
      () => {},
    );
    await tick();

    expect(handle.getState().data).toBe(3);
  });

  it("does not fetch while disabled", async () => {
    const fn = vi.fn(async () => 1);
    const qc = new QueryClient();

    qc.observe({ key: ["off"], fn, enabled: false }, () => {});
    await tick();

    expect(fn).not.toHaveBeenCalled();
  });

  it("refetches on window focus when stale", async () => {
    const fn = vi.fn(async () => 1);
    const qc = new QueryClient();

    qc.observe({ key: ["focus"], fn, staleTime: 0 }, () => {});
    await tick();
    expect(fn).toHaveBeenCalledTimes(1);

    focusManager.set(false);
    focusManager.set(true);
    await tick();

    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("refetches when the network returns", async () => {
    const fn = vi.fn(async () => 1);
    const qc = new QueryClient();

    qc.observe({ key: ["net"], fn, staleTime: 0 }, () => {});
    await tick();
    fn.mockClear();

    onlineManager.set(false);
    onlineManager.set(true);
    await tick();

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("polls on an interval", async () => {
    const fn = vi.fn(async () => 1);
    const qc = new QueryClient();

    const handle = qc.observe({ key: ["poll"], fn, refetchInterval: 10 }, () => {});
    await tick(35);
    handle.unsubscribe();

    expect(fn.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("stops polling after unsubscribe", async () => {
    const fn = vi.fn(async () => 1);
    const qc = new QueryClient();

    const handle = qc.observe({ key: ["poll"], fn, refetchInterval: 10 }, () => {});
    await tick(15);
    handle.unsubscribe();
    const afterUnsubscribe = fn.mock.calls.length;
    await tick(40);

    expect(fn.mock.calls.length).toBe(afterUnsubscribe);
  });
});

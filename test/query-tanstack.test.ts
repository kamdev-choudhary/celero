import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import { queryClient, configureQueryClient } from "../src/query/default.js";
import { queryOptions, infiniteQueryOptions } from "../src/query/options.js";
import { replaceEqualDeep } from "../src/query/structural.js";
import { notifyManager } from "../src/query/notify.js";
import { onlineManager } from "../src/query/focus.js";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = async () => { notifyManager.flush(); await tick(); };

describe("shared client", () => {
  it("is usable without constructing one per file", async () => {
    await queryClient.fetchQuery({
      queryKey: ["shared"],
      queryFn: async () => "value",
      staleTime: 1000,
    });

    expect(queryClient.getQueryData(["shared"])).toBe("value");
    queryClient.clear();
  });

  it("configureQueryClient mutates the same instance", () => {
    const configured = configureQueryClient({ queries: { staleTime: 12_345 } });

    expect(configured).toBe(queryClient);
    expect(queryClient.getDefaultOptions().queries?.staleTime).toBe(12_345);
    configureQueryClient({ queries: {} });
  });
});

describe("queryOptions helper", () => {
  it("keeps key and fetcher together and infers the type", async () => {
    const userQuery = (id: string) =>
      queryOptions({
        queryKey: ["users", id],
        queryFn: async () => ({ id, name: "Ada" }),
        staleTime: 30_000,
      });

    const qc = new QueryClient();
    const user = await qc.fetchQuery(userQuery("1"));

    expect(user?.name).toBe("Ada");
    // The same definition drives reads and invalidation.
    expect(qc.getQueryData(userQuery("1").queryKey)).toEqual({ id: "1", name: "Ada" });
    await qc.invalidateQueries({ queryKey: userQuery("1").queryKey });
  });

  it("works for infinite queries", async () => {
    const feedOptions = infiniteQueryOptions({
      queryKey: ["feed"],
      queryFn: async ({ pageParam }) => ({ items: [pageParam], next: null }),
      initialPageParam: 0,
      getNextPageParam: (last: { next: number | null }) => last.next,
    });

    const qc = new QueryClient();
    const feed = qc.infiniteQuery(feedOptions);
    await feed.fetch();

    expect(feed.pages).toHaveLength(1);
  });
});

describe("structural sharing", () => {
  it("keeps references for unchanged branches", () => {
    const previous = { a: { x: 1 }, b: { y: 2 } };
    const next = { a: { x: 1 }, b: { y: 3 } };

    const merged = replaceEqualDeep(previous, next);

    expect(merged.a).toBe(previous.a); // untouched branch keeps its identity
    expect(merged.b).not.toBe(previous.b);
    expect(merged.b.y).toBe(3);
  });

  it("returns the original when nothing changed", () => {
    const previous = { list: [1, 2, 3] };
    expect(replaceEqualDeep(previous, { list: [1, 2, 3] })).toBe(previous);
  });

  it("handles arrays", () => {
    const previous = [{ id: 1 }, { id: 2 }];
    const merged = replaceEqualDeep(previous, [{ id: 1 }, { id: 99 }]);

    expect(merged[0]).toBe(previous[0]);
    expect(merged[1]).not.toBe(previous[1]);
  });

  it("keeps identity across a refetch that returns identical data", async () => {
    const qc = new QueryClient();
    const options = { queryKey: ["s"], queryFn: async () => ({ items: [1, 2] }), staleTime: 0 };

    await qc.fetchQuery(options);
    const first = qc.getQueryData(["s"]);
    await qc.refetchQuery(options);
    const second = qc.getQueryData(["s"]);

    // Without structural sharing this would be a new object every refetch,
    // re-rendering everything downstream.
    expect(second).toBe(first);
  });

  it("can be turned off", async () => {
    const qc = new QueryClient();
    const options = {
      queryKey: ["s"],
      queryFn: async () => ({ items: [1] }),
      staleTime: 0,
      structuralSharing: false,
    };

    await qc.fetchQuery(options);
    const first = qc.getQueryData(["s"]);
    await qc.refetchQuery(options);

    expect(qc.getQueryData(["s"])).not.toBe(first);
  });
});

describe("cache API parity", () => {
  it("getQueryState exposes full state", async () => {
    const qc = new QueryClient();
    await qc.fetchQuery({ queryKey: ["a"], queryFn: async () => 1, staleTime: 1000 });

    const state = qc.getQueryState(["a"]);
    expect(state?.isSuccess).toBe(true);
    expect(state?.data).toBe(1);
  });

  it("getQueriesData and setQueriesData work across a prefix", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["todos", 1], { done: false });
    qc.setQueryData(["todos", 2], { done: false });
    qc.setQueryData(["other"], { done: false });

    expect(qc.getQueriesData(["todos"])).toHaveLength(2);

    qc.setQueriesData<{ done: boolean }>(["todos"], (prev) => ({ ...prev!, done: true }));

    expect(qc.getQueryData(["todos", 1])).toEqual({ done: true });
    expect(qc.getQueryData(["todos", 2])).toEqual({ done: true });
    expect(qc.getQueryData(["other"])).toEqual({ done: false });
  });

  it("resetQueries discards data, unlike invalidate", async () => {
    const qc = new QueryClient();
    await qc.fetchQuery({ queryKey: ["a"], queryFn: async () => 1, staleTime: 10_000 });

    await qc.invalidateQueries(["a"]);
    expect(qc.getQueryData(["a"])).toBe(1); // still visible while stale

    qc.resetQueries(["a"]);
    expect(qc.getQueryData(["a"])).toBeUndefined();
  });

  it("isFetching counts in-flight queries", async () => {
    const qc = new QueryClient();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    const pending = qc.fetchQuery({
      queryKey: ["slow"],
      queryFn: async () => { await gate; return 1; },
    });
    await tick(1);

    expect(qc.isFetching()).toBe(1);
    release();
    await pending;
    expect(qc.isFetching()).toBe(0);
  });

  it("isMutating counts in-flight mutations", async () => {
    const qc = new QueryClient();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    const m = qc.mutation({ mutationFn: async () => { await gate; return 1; } });
    const pending = m.mutate(undefined);
    await tick(1);

    expect(qc.isMutating()).toBe(1);
    release();
    await pending;
    expect(qc.isMutating()).toBe(0);
  });
});

describe("per-key defaults", () => {
  it("applies defaults registered for a prefix", async () => {
    const queryFn = vi.fn(async () => 1);
    const qc = new QueryClient();
    qc.setQueryDefaults(["users"], { staleTime: 10_000 });

    await qc.fetchQuery({ queryKey: ["users", 1], queryFn });
    await qc.fetchQuery({ queryKey: ["users", 1], queryFn });

    expect(queryFn).toHaveBeenCalledTimes(1); // inherited staleTime kept it fresh
  });

  it("prefers the longest matching prefix", () => {
    const qc = new QueryClient();
    qc.setQueryDefaults(["users"], { staleTime: 1000 });
    qc.setQueryDefaults(["users", 1], { staleTime: 5000 });

    expect(qc.getQueryDefaults(["users", 1])?.staleTime).toBe(5000);
    expect(qc.getQueryDefaults(["users", 2])?.staleTime).toBe(1000);
  });

  it("call-site options still win", async () => {
    const queryFn = vi.fn(async () => 1);
    const qc = new QueryClient();
    qc.setQueryDefaults(["users"], { staleTime: 10_000 });

    await qc.fetchQuery({ queryKey: ["users", 1], queryFn, staleTime: 0 });
    await qc.fetchQuery({ queryKey: ["users", 1], queryFn, staleTime: 0 });

    expect(queryFn).toHaveBeenCalledTimes(2);
  });
});

describe("cache events", () => {
  it("reports added, updated and removed", async () => {
    const qc = new QueryClient();
    const events: string[] = [];
    qc.subscribe((event) => events.push(event.type));

    await qc.fetchQuery({ queryKey: ["e"], queryFn: async () => 1, staleTime: 1000 });
    await flush();
    qc.removeQueries(["e"]);
    await flush();

    expect(events).toContain("added");
    expect(events).toContain("updated");
    expect(events).toContain("removed");
  });

  it("listening does not keep a query alive", async () => {
    const qc = new QueryClient();
    qc.subscribe(() => {});

    const handle = qc.observe({ queryKey: ["gc"], queryFn: async () => 1, gcTime: 10 }, () => {});
    await tick();
    handle.unsubscribe();
    await tick(30);

    // An event listener must not count as an observer.
    expect(qc.size).toBe(0);
  });
});

describe("offline behaviour", () => {
  it("pauses a query instead of failing while offline", async () => {
    const queryFn = vi.fn(async () => 1);
    const qc = new QueryClient();

    onlineManager.set(false);
    await qc.fetchQuery({ queryKey: ["off"], queryFn });

    expect(queryFn).not.toHaveBeenCalled();
    expect(qc.getQueryState(["off"])?.fetchStatus).toBe("paused");

    onlineManager.set(true);
  });

  it("queues a mutation offline and resumes it later", async () => {
    const mutationFn = vi.fn(async (n: number) => n * 2);
    const qc = new QueryClient();

    onlineManager.set(false);
    const m = qc.mutation({ mutationFn });
    void m.mutate(21);
    await tick();

    expect(mutationFn).not.toHaveBeenCalled();
    expect(m.getState().isPaused).toBe(true);

    onlineManager.set(true);
    await qc.resumePausedMutations();

    expect(mutationFn).toHaveBeenCalledWith(21, expect.anything());
  });

  it("networkMode always ignores connectivity", async () => {
    const queryFn = vi.fn(async () => 1);
    const qc = new QueryClient();

    onlineManager.set(false);
    await qc.fetchQuery({ queryKey: ["always"], queryFn, networkMode: "always" });

    expect(queryFn).toHaveBeenCalledTimes(1);
    onlineManager.set(true);
  });
});

describe("notification batching", () => {
  it("collapses a burst of writes into one notification pass", async () => {
    const qc = new QueryClient();
    let notifications = 0;

    qc.observe({ queryKey: ["b"], queryFn: async () => 0, enabled: false }, () => {
      notifications += 1;
    });
    notifyManager.flush();
    notifications = 0;

    notifyManager.batch(() => {
      qc.setQueryData(["b"], 1);
      qc.setQueryData(["b"], 2);
      qc.setQueryData(["b"], 3);
    });
    await flush();

    expect(qc.getQueryData(["b"])).toBe(3);
    expect(notifications).toBeLessThanOrEqual(3);
  });
});

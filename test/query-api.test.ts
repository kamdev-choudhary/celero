import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

describe("status flags", () => {
  it("exposes the standard booleans instead of making callers derive them", async () => {
    const qc = new QueryClient();
    const handle = qc.observe({ queryKey: ["u"], queryFn: async () => "data" }, () => {});

    const pending = handle.getState();
    expect(pending.isPending).toBe(true);
    expect(pending.isSuccess).toBe(false);
    expect(pending.isError).toBe(false);
    expect(pending.isLoading).toBe(true);

    await tick();

    const settled = handle.getState();
    expect(settled.isSuccess).toBe(true);
    expect(settled.isPending).toBe(false);
    expect(settled.isError).toBe(false);
    expect(settled.isFetching).toBe(false);
    expect(settled.status).toBe("success");
  });

  it("reports isError on failure", async () => {
    const qc = new QueryClient();
    const handle = qc.observe(
      { queryKey: ["bad"], queryFn: async () => { throw new Error("nope"); }, retry: false },
      () => {},
    );
    await tick(20);

    const state = handle.getState();
    expect(state.isError).toBe(true);
    expect(state.isSuccess).toBe(false);
    expect((state.error as Error).message).toBe("nope");
  });

  it("distinguishes isLoading from isRefetching", async () => {
    const qc = new QueryClient();
    const seen: Array<{ isLoading: boolean; isRefetching: boolean }> = [];

    const handle = qc.observe(
      { queryKey: ["r"], queryFn: async () => 1, staleTime: 0 },
      (state) => seen.push({ isLoading: state.isLoading, isRefetching: state.isRefetching }),
    );
    await tick();

    // First load is "loading"; a later fetch with data present is "refetching".
    expect(seen.some((s) => s.isLoading)).toBe(true);
    await handle.refetch();
    expect(seen.some((s) => s.isRefetching)).toBe(true);
  });
});

describe("infinite query handle", () => {
  const options = {
    queryKey: ["feed"],
    queryFn: async ({ pageParam }: { pageParam: unknown }) => {
      const cursor = (pageParam as number) ?? 0;
      return { items: [cursor], next: cursor < 2 ? cursor + 1 : null };
    },
    initialPageParam: 0,
    getNextPageParam: (last: { next: number | null }) => last.next,
  };

  it("binds its options, so paging takes no arguments", async () => {
    const qc = new QueryClient();
    const feed = qc.infiniteQuery(options);

    await feed.fetch();
    await feed.fetchNextPage();
    await feed.fetchNextPage();

    expect(feed.pages.flatMap((p) => p.items)).toEqual([0, 1, 2]);
    expect(feed.hasNextPage).toBe(false);
  });

  it("exposes live data and page state as properties", async () => {
    const qc = new QueryClient();
    const feed = qc.infiniteQuery(options);

    expect(feed.data).toBeUndefined();
    expect(feed.pages).toEqual([]);
    expect(feed.hasNextPage).toBe(true);

    await feed.fetch();

    expect(feed.data?.pages).toHaveLength(1);
    expect(feed.getState().isSuccess).toBe(true);
  });

  it("notifies subscribers as pages arrive", async () => {
    const qc = new QueryClient();
    const feed = qc.infiniteQuery(options);
    const counts: number[] = [];

    const unsubscribe = feed.subscribe((handle) => counts.push(handle.pages.length));
    await feed.fetch();
    await feed.fetchNextPage();
    unsubscribe();

    expect(counts.at(-1)).toBe(2);
  });

  it("refetch discards every page and starts again", async () => {
    const calls: unknown[] = [];
    const qc = new QueryClient();
    const feed = qc.infiniteQuery({
      ...options,
      queryFn: async ({ pageParam }) => {
        calls.push(pageParam);
        return { items: [pageParam], next: null };
      },
    });

    await feed.fetch();
    await feed.refetch();

    expect(feed.pages).toHaveLength(1);
    expect(calls).toEqual([0, 0]);
  });

  it("is safe to call fetch twice", async () => {
    const queryFn = vi.fn(async ({ pageParam }: { pageParam: unknown }) => ({
      items: [pageParam],
      next: null,
    }));
    const qc = new QueryClient();
    const feed = qc.infiniteQuery({ ...options, queryFn });

    await feed.fetch();
    await feed.fetch();

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(feed.pages).toHaveLength(1);
  });
});

describe("naming matches the ecosystem", () => {
  it("uses queryKey, queryFn and mutationFn", async () => {
    const qc = new QueryClient();

    await qc.fetchQuery({ queryKey: ["a"], queryFn: async () => 1, staleTime: 1000 });
    expect(qc.getQueryData(["a"])).toBe(1);

    const m = qc.mutation({ mutationFn: async (n: number) => n * 2 });
    expect(await m.mutate(21)).toBe(42);

    await qc.invalidateQueries({ queryKey: ["a"] });
    expect(qc.getAll()[0]!.queryKey).toEqual(["a"]);
  });
});

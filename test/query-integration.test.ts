import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.js";
import { QueryClient } from "../src/query/client.js";
import { isCanceledError } from "../src/errors.js";
import { jsonResponse, mockFetch } from "./helpers.js";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

describe("query layer over the celero client", () => {
  it("fetches through the transport and caches at the query level", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1, name: "Ada" }));
    const api = createClient({ baseURL: "https://api.test", fetch });
    const qc = new QueryClient();

    const load = () =>
      qc.fetchQuery({
        queryKey: ["users", 1],
        queryFn: ({ signal }) => api.get("/users/:id", { pathParams: { id: 1 }, signal }).then((r) => r.data),
        staleTime: 10_000,
      });

    expect(await load()).toEqual({ id: 1, name: "Ada" });
    await load();

    expect(fetch.calls).toHaveLength(1);
  });

  it("threads the query signal into the request", async () => {
    let observed: AbortSignal | undefined;
    const api = createClient({
      baseURL: "https://api.test",
      fetch: (_url, init) => {
        observed = init.signal ?? undefined;
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      },
    });
    const qc = new QueryClient();

    const pending = qc.fetchQuery({
      queryKey: ["slow"],
      queryFn: ({ signal }) => api.get("/slow", { signal }).then((r) => r.data),
      retry: false,
    });
    pending.catch(() => undefined);
    await tick();

    qc.cancelQueries(["slow"]);
    await tick();

    expect(observed?.aborted).toBe(true);
    await expect(pending).rejects.toSatisfy(isCanceledError);
  });

  it("composes with transport-level retry without double-counting", async () => {
    const fetch = mockFetch(
      jsonResponse({}, { status: 503 }),
      jsonResponse({ ok: true }),
    );
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      retry: { attempts: 2, delay: 0, jitter: false },
    });
    const qc = new QueryClient();

    const data = await qc.fetchQuery({
      queryKey: ["x"],
      queryFn: ({ signal }) => api.get("/x", { signal }).then((r) => r.data),
      retry: false, // the transport already retried
    });

    expect(data).toEqual({ ok: true });
    expect(fetch.calls).toHaveLength(2);
  });

  it("drives a full optimistic update against the client", async () => {
    const fetch = mockFetch(
      jsonResponse({ id: 1, title: "old" }),
      jsonResponse({ id: 1, title: "new" }),
      jsonResponse({ id: 1, title: "new" }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch });
    const qc = new QueryClient();

    const queryKey = ["todo", 1];
    await qc.fetchQuery({
      queryKey,
      queryFn: ({ signal }) => api.get("/todos/1", { signal }).then((r) => r.data),
      staleTime: 10_000,
    });
    expect(qc.getQueryData(queryKey)).toEqual({ id: 1, title: "old" });

    const update = qc.mutation<unknown, Error, string, { previous: unknown }>({
      mutationFn: (title) => api.put("/todos/1", { title }).then((r) => r.data),
      onMutate: (title) => {
        const previous = qc.getQueryData(queryKey);
        qc.setQueryData(queryKey, { id: 1, title });
        return { previous };
      },
      onError: (_e, _v, ctx) => qc.setQueryData(queryKey, ctx!.previous),
    });

    const pending = update.mutate("new");
    expect(qc.getQueryData(queryKey)).toEqual({ id: 1, title: "new" }); // instant
    await pending;
    expect(qc.getQueryData(queryKey)).toEqual({ id: 1, title: "new" });
  });

  it("paginates a cursor API", async () => {
    const fetch = mockFetch(
      jsonResponse({ items: ["a", "b"], next: "c1" }),
      jsonResponse({ items: ["c", "d"], next: null }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch });
    const qc = new QueryClient();

    const options = {
      queryKey: ["feed"],
      queryFn: ({ pageParam, signal }: { pageParam: unknown; signal: AbortSignal }) =>
        api
          .get<{ items: string[]; next: string | null }>("/feed", {
            params: { cursor: pageParam as string | undefined },
            signal,
          })
          .then((r) => r.data),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last: { next: string | null }) => last.next,
    };

    const feed = qc.infiniteQuery(options);
    await feed.fetch();
    const data = await feed.fetchNextPage();

    expect(data.pages.flatMap((page) => page.items)).toEqual(["a", "b", "c", "d"]);
    expect(feed.hasNextPage).toBe(false);
    // The cursor made it into the second request.
    expect(fetch.calls[1]!.url).toContain("cursor=c1");
  });

  it("invalidating after a write refetches watched data", async () => {
    const fetch = mockFetch(
      jsonResponse({ count: 1 }),
      jsonResponse({ ok: true }),
      jsonResponse({ count: 2 }),
    );
    const api = createClient({ baseURL: "https://api.test", fetch });
    const qc = new QueryClient();

    const seen: unknown[] = [];
    qc.observe(
      {
        queryKey: ["counter"],
        queryFn: ({ signal }) => api.get("/counter", { signal }).then((r) => r.data),
        staleTime: 10_000,
      },
      (state) => seen.push(state.data),
    );
    await tick();

    const bump = qc.mutation({
      mutationFn: () => api.post("/counter/bump").then((r) => r.data),
      onSettled: () => qc.invalidateQueries(["counter"]),
    });
    await bump.mutate(undefined);
    await tick();

    expect(qc.getQueryData(["counter"])).toEqual({ count: 2 });
    expect(seen).toContainEqual({ count: 2 });
  });
});

// @vitest-environment jsdom
import { useState } from "react";
import { act, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import {
  QueryClientProvider,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "../src/react/index.js";

afterEach(cleanup);
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const wrap = (client: QueryClient) => ({ children }: { children?: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

describe("react regressions", () => {
  it("dependent query runs once its dependency arrives", async () => {
    const client = new QueryClient();
    const detailFn = vi.fn(async () => "detail");

    function Page() {
      const [userId, setUserId] = useState<string | null>(null);
      const { data } = useQuery({
        queryKey: ["detail", userId],
        queryFn: detailFn,
        enabled: userId !== null,
        staleTime: 10_000,
      });
      return (
        <div>
          <span>{data ?? "-"}</span>
          <button onClick={() => setUserId("1")}>load</button>
        </div>
      );
    }

    render(<Page />, { wrapper: wrap(client) });
    await tick();
    expect(detailFn).not.toHaveBeenCalled();

    act(() => screen.getByText("load").click());
    await waitFor(() => expect(screen.getByText("detail")).toBeTruthy());
  });

  it("invalidating mid-flight yields fresh data, not the stale in-flight result", async () => {
    const client = new QueryClient();
    let version = 0;
    const gates: Array<() => void> = [];
    const queryFn = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          const v = ++version;
          gates.push(() => resolve(v));
        }),
    );
    const options = { queryKey: ["i"], queryFn, staleTime: 10_000 };

    const handle = client.observe(options, () => {});
    await tick(1);

    // Data changed on the server while request #1 is still in flight.
    void client.invalidateQueries(["i"]);
    await tick(1);
    gates.forEach((g) => g());
    await tick(5);

    expect(queryFn.mock.calls.length).toBeGreaterThanOrEqual(2);
    handle.unsubscribe();
  });

  it("refetch works even while the query is disabled", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async () => "forced");

    const handle = client.observe({ queryKey: ["j"], queryFn, enabled: false }, () => {});
    await tick();
    expect(queryFn).not.toHaveBeenCalled();

    // An explicit call is a deliberate action, not an automatic trigger.
    await handle.refetch();
    expect(queryFn).toHaveBeenCalledTimes(1);
    handle.unsubscribe();
  });

  it("keepPreviousData does not leak the old key's data after the new one loads", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async ({ queryKey }: { queryKey: readonly unknown[] }) => `page-${String(queryKey[1])}`);

    function Pager() {
      const [page, setPage] = useState(1);
      const { data, isPlaceholder } = useQuery({
        queryKey: ["p", page],
        queryFn,
        keepPreviousData: true,
        staleTime: 10_000,
      });
      return (
        <div>
          <span>{data ?? "-"}</span>
          <em>{isPlaceholder ? "stale" : "fresh"}</em>
          <button onClick={() => setPage(2)}>next</button>
        </div>
      );
    }

    render(<Pager />, { wrapper: wrap(client) });
    await waitFor(() => expect(screen.getByText("page-1")).toBeTruthy());

    act(() => screen.getByText("next").click());
    await waitFor(() => expect(screen.getByText("page-2")).toBeTruthy());
    expect(screen.getByText("fresh")).toBeTruthy();
  });

  it("action callbacks keep their identity across renders", async () => {
    const client = new QueryClient();
    const seen = { mutate: new Set<unknown>(), next: new Set<unknown>() };

    function Page() {
      const [n, setN] = useState(0);
      const mutation = useMutation({ mutationFn: async () => n });
      const feed = useInfiniteQuery({
        queryKey: ["feed"],
        queryFn: async ({ pageParam }) => pageParam,
        initialPageParam: 0,
        getNextPageParam: (last: number) => (last < 2 ? last + 1 : undefined),
      });
      seen.mutate.add(mutation.mutate);
      seen.next.add(feed.fetchNextPage);
      return <button onClick={() => setN((v) => v + 1)}>render {n}</button>;
    }

    render(<Page />, { wrapper: wrap(client) });
    await tick();
    act(() => screen.getByText(/render/).click());
    act(() => screen.getByText(/render/).click());

    expect(seen.mutate.size).toBe(1);
    expect(seen.next.size).toBe(1);
  });
});

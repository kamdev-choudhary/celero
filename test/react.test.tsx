// @vitest-environment jsdom
import { StrictMode, useState } from "react";
import { act, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import { queryOptions } from "../src/query/options.js";
import {
  QueryClientProvider,
  useIsMutating,
  useInfiniteQuery,
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
} from "../src/react/index.js";

afterEach(cleanup);

function wrapper(client: QueryClient) {
  return ({ children }: { children?: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe("useQuery", () => {
  it("renders pending then data", async () => {
    const client = new QueryClient();
    const options = queryOptions({
      queryKey: ["user"],
      queryFn: async () => ({ name: "Ada" }),
      staleTime: 10_000,
    });

    function User() {
      const { data, isPending } = useQuery(options);
      return <div>{isPending ? "loading" : data!.name}</div>;
    }

    render(<User />, { wrapper: wrapper(client) });

    expect(screen.getByText("loading")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Ada")).toBeTruthy());
  });

  it("fetches once for many components sharing a key", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async () => "shared");
    const options = { queryKey: ["shared"], queryFn, staleTime: 10_000 };

    function Item() {
      const { data } = useQuery(options);
      return <span>{data ?? "-"}</span>;
    }

    render(
      <>
        <Item />
        <Item />
        <Item />
      </>,
      { wrapper: wrapper(client) },
    );

    await waitFor(() => expect(screen.getAllByText("shared")).toHaveLength(3));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("does not double-fetch under StrictMode", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async () => "once");

    function Item() {
      const { data } = useQuery({ queryKey: ["strict"], queryFn, staleTime: 10_000 });
      return <span>{data ?? "-"}</span>;
    }

    render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <Item />
        </QueryClientProvider>
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByText("once")).toBeTruthy());
    // Construction is side-effect free; only the committed subscription fetches.
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("refetches when the key changes", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async ({ queryKey }) => `user-${queryKey[1]}`);

    function User() {
      const [id, setId] = useState(1);
      const { data } = useQuery({ queryKey: ["u", id], queryFn, staleTime: 10_000 });
      return (
        <div>
          <span>{data ?? "-"}</span>
          <button onClick={() => setId(2)}>next</button>
        </div>
      );
    }

    render(<User />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("user-1")).toBeTruthy());

    act(() => screen.getByText("next").click());
    await waitFor(() => expect(screen.getByText("user-2")).toBeTruthy());
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it("surfaces errors", async () => {
    const client = new QueryClient();

    function Boom() {
      const { error, isError } = useQuery({
        queryKey: ["boom"],
        queryFn: async () => { throw new Error("nope"); },
        retry: false,
      });
      return <div>{isError ? (error as Error).message : "ok"}</div>;
    }

    render(<Boom />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("nope")).toBeTruthy());
  });

  it("exposes refetch", async () => {
    const client = new QueryClient();
    let count = 0;

    function Counter() {
      const { data, refetch } = useQuery({
        queryKey: ["c"],
        queryFn: async () => ++count,
        staleTime: 10_000,
      });
      return <button onClick={() => void refetch()}>{data ?? "-"}</button>;
    }

    render(<Counter />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("1")).toBeTruthy());

    await act(async () => { screen.getByText("1").click(); });
    await waitFor(() => expect(screen.getByText("2")).toBeTruthy());
  });

  it("falls back to the shared client without a provider", async () => {
    function Solo() {
      const { data } = useQuery({
        queryKey: ["no-provider"],
        queryFn: async () => "works",
        staleTime: 10_000,
      });
      return <div>{data ?? "-"}</div>;
    }

    render(<Solo />);
    await waitFor(() => expect(screen.getByText("works")).toBeTruthy());
  });

  it("unsubscribes on unmount so queries can be collected", async () => {
    const client = new QueryClient();

    function Item() {
      useQuery({ queryKey: ["gc"], queryFn: async () => 1, gcTime: 10 });
      return null;
    }

    const view = render(<Item />, { wrapper: wrapper(client) });
    await waitFor(() => expect(client.size).toBe(1));

    view.unmount();
    await new Promise((r) => setTimeout(r, 40));
    expect(client.size).toBe(0);
  });
});

describe("useMutation", () => {
  it("runs and reports pending then success", async () => {
    const client = new QueryClient();

    function Form() {
      const { mutate, isPending, data } = useMutation({
        mutationFn: async (name: string) => `hello ${name}`,
      });
      return (
        <div>
          <button onClick={() => mutate("Ada")}>go</button>
          <span>{isPending ? "saving" : (data ?? "idle")}</span>
        </div>
      );
    }

    render(<Form />, { wrapper: wrapper(client) });
    expect(screen.getByText("idle")).toBeTruthy();

    await act(async () => { screen.getByText("go").click(); });
    await waitFor(() => expect(screen.getByText("hello Ada")).toBeTruthy());
  });

  it("captures errors instead of throwing an unhandled rejection", async () => {
    const client = new QueryClient();

    function Form() {
      const { mutate, error, isError } = useMutation({
        mutationFn: async () => { throw new Error("rejected"); },
      });
      return (
        <div>
          <button onClick={() => mutate(undefined)}>go</button>
          <span>{isError ? (error as Error).message : "-"}</span>
        </div>
      );
    }

    render(<Form />, { wrapper: wrapper(client) });
    await act(async () => { screen.getByText("go").click(); });

    await waitFor(() => expect(screen.getByText("rejected")).toBeTruthy());
  });

  it("mutateAsync rejects so callers can await it", async () => {
    const client = new QueryClient();
    let captured: unknown;

    function Form() {
      const { mutateAsync } = useMutation({
        mutationFn: async () => { throw new Error("boom"); },
      });
      return (
        <button onClick={() => void mutateAsync(undefined).catch((e) => { captured = e; })}>
          go
        </button>
      );
    }

    render(<Form />, { wrapper: wrapper(client) });
    await act(async () => { screen.getByText("go").click(); });

    await waitFor(() => expect((captured as Error)?.message).toBe("boom"));
  });

  it("drives an optimistic update", async () => {
    const client = new QueryClient();
    client.setQueryData(["todo"], { done: false });

    function Toggle() {
      const qc = useQueryClient();
      const { data } = useQuery<{ done: boolean }>({
        queryKey: ["todo"],
        queryFn: async () => ({ done: false }),
        staleTime: 10_000,
      });
      const { mutate } = useMutation<unknown, Error, boolean, { previous: unknown }>({
        mutationFn: async () => { await new Promise((r) => setTimeout(r, 20)); return { done: true }; },
        onMutate: (done) => {
          const previous = qc.getQueryData(["todo"]);
          qc.setQueryData(["todo"], { done });
          return { previous };
        },
      });
      return (
        <div>
          <button onClick={() => mutate(true)}>toggle</button>
          <span>{data?.done ? "done" : "pending"}</span>
        </div>
      );
    }

    render(<Toggle />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("pending")).toBeTruthy());

    act(() => screen.getByText("toggle").click());
    // Updates before the request settles.
    await waitFor(() => expect(screen.getByText("done")).toBeTruthy());
  });
});

describe("useInfiniteQuery", () => {
  it("loads and appends pages", async () => {
    const client = new QueryClient();
    const options = {
      queryKey: ["feed"],
      queryFn: async ({ pageParam }: { pageParam: unknown }) => {
        const n = (pageParam as number) ?? 0;
        return { items: [n], next: n < 2 ? n + 1 : null };
      },
      initialPageParam: 0,
      getNextPageParam: (last: { next: number | null }) => last.next,
    };

    function Feed() {
      const { pages, fetchNextPage, hasNextPage } = useInfiniteQuery(options);
      return (
        <div>
          <span>{pages.flatMap((p) => p.items).join(",") || "-"}</span>
          <button onClick={() => void fetchNextPage()}>more</button>
          <em>{hasNextPage ? "more-available" : "end"}</em>
        </div>
      );
    }

    render(<Feed />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("0")).toBeTruthy());

    await act(async () => { screen.getByText("more").click(); });
    await waitFor(() => expect(screen.getByText("0,1")).toBeTruthy());
  });
});

describe("useIsFetching", () => {
  it("counts in-flight queries", async () => {
    const client = new QueryClient();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    function Status() {
      const count = useIsFetching();
      return <div>fetching:{count}</div>;
    }
    function Slow() {
      useQuery({ queryKey: ["slow"], queryFn: async () => { await gate; return 1; } });
      return null;
    }

    render(
      <>
        <Status />
        <Slow />
      </>,
      { wrapper: wrapper(client) },
    );

    await waitFor(() => expect(screen.getByText("fetching:1")).toBeTruthy());
    await act(async () => { release(); await gate; });
    await waitFor(() => expect(screen.getByText("fetching:0")).toBeTruthy());
  });
});

describe("regressions", () => {
  it("useIsMutating tracks mutations, not query cache events", async () => {
    const client = new QueryClient();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    function Status() {
      return <div>mutating:{useIsMutating()}</div>;
    }
    function Form() {
      const { mutate } = useMutation({ mutationFn: async () => { await gate; return 1; } });
      return <button onClick={() => mutate(undefined)}>go</button>;
    }

    render(<><Status /><Form /></>, { wrapper: wrapper(client) });
    expect(screen.getByText("mutating:0")).toBeTruthy();

    act(() => screen.getByText("go").click());
    // Mutations are not cache entries, so the query channel never fires for them.
    await waitFor(() => expect(screen.getByText("mutating:1")).toBeTruthy());

    await act(async () => { release(); await gate; });
    await waitFor(() => expect(screen.getByText("mutating:0")).toBeTruthy());
  });

  it("releases mutations when components unmount", async () => {
    const client = new QueryClient();
    function Form() {
      useMutation({ mutationFn: async () => 1 });
      return null;
    }

    for (let i = 0; i < 5; i++) {
      render(<Form />, { wrapper: wrapper(client) }).unmount();
    }
    await act(async () => {});

    // Without disposal every mount would leave one behind for the client's life.
    expect(client.mutationCount).toBe(0);
  });

  it("useInfiniteQuery follows a changed queryKey", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async ({ queryKey }: { queryKey: readonly unknown[] }) => ({
      items: [`${String(queryKey[1])}`],
      next: null,
    }));

    function Feed() {
      const [topic, setTopic] = useState("a");
      const { pages } = useInfiniteQuery({
        queryKey: ["feed", topic],
        queryFn,
        initialPageParam: 0,
        getNextPageParam: () => null,
      });
      return (
        <div>
          <span>{pages.flatMap((p) => p.items).join(",") || "-"}</span>
          <button onClick={() => setTopic("b")}>switch</button>
        </div>
      );
    }

    render(<Feed />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("a")).toBeTruthy());

    act(() => screen.getByText("switch").click());
    await waitFor(() => expect(screen.getByText("b")).toBeTruthy());
  });

  it("useQuery picks up option changes beyond the key", async () => {
    const client = new QueryClient();

    function Item() {
      const [upper, setUpper] = useState(false);
      const { data } = useQuery<string>({
        queryKey: ["sel"],
        queryFn: async () => "abc",
        staleTime: 10_000,
        select: (d) => (upper ? (d as string).toUpperCase() : d) as string,
      });
      return (
        <div>
          <span>{data ?? "-"}</span>
          <button onClick={() => setUpper(true)}>up</button>
        </div>
      );
    }

    render(<Item />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("abc")).toBeTruthy());

    act(() => screen.getByText("up").click());
    await waitFor(() => expect(screen.getByText("ABC")).toBeTruthy());
  });

  it("does not loop when select returns a fresh array each render", async () => {
    const client = new QueryClient();
    let renders = 0;

    function List() {
      renders += 1;
      const { data } = useQuery<number[]>({
        queryKey: ["list"],
        queryFn: async () => [1, 2, 3],
        staleTime: 10_000,
        // A new array identity on every call; deep-equality must absorb it.
        select: (d) => (d as number[]).filter((n) => n > 1),
      });
      return <span>{data?.join(",") ?? "-"}</span>;
    }

    render(<List />, { wrapper: wrapper(client) });
    await waitFor(() => expect(screen.getByText("2,3")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));

    expect(renders).toBeLessThan(10);
  });
});

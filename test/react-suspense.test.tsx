// @vitest-environment jsdom
import { Component, Suspense, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import { onlineManager } from "../src/query/focus.js";
import { QueryClientProvider, useSuspenseQuery } from "../src/react/index.js";

afterEach(() => {
  cleanup();
  onlineManager.set(true);
});

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

class Boundary extends Component<
  { children: ReactNode; onReset?: () => void },
  { error: unknown }
> {
  override state: { error: unknown } = { error: undefined };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render() {
    if (this.state.error === undefined) return this.props.children;
    return (
      <button
        onClick={() => {
          this.props.onReset?.();
          this.setState({ error: undefined });
        }}
      >
        caught: {String((this.state.error as Error).message)}
      </button>
    );
  }
}

function setup(client: QueryClient, ui: ReactNode, onReset?: () => void) {
  return render(
    <QueryClientProvider client={client}>
      <Boundary onReset={onReset}>
        <Suspense fallback={<span>loading</span>}>{ui}</Suspense>
      </Boundary>
    </QueryClientProvider>,
  );
}

describe("useSuspenseQuery", () => {
  it("suspends until data arrives, then renders it", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async () => {
      await tick(20);
      return { name: "Ada" };
    });

    function User() {
      const { data } = useSuspenseQuery({ queryKey: ["user"], queryFn });
      expectTypeOf(data).toEqualTypeOf<{ name: string }>();
      return <span>{data.name}</span>;
    }

    setup(client, <User />);
    expect(screen.getByText("loading")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Ada")).toBeTruthy());
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("renders immediately when the data is already cached", () => {
    const client = new QueryClient();
    client.setQueryData(["cached"], "hit");

    function View() {
      const { data } = useSuspenseQuery({
        queryKey: ["cached"],
        queryFn: async () => "miss",
        staleTime: Infinity,
      });
      return <span>{data}</span>;
    }

    setup(client, <View />);
    expect(screen.getByText("hit")).toBeTruthy();
  });

  it("several suspended components share one request", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async () => {
      await tick(20);
      return "shared";
    });

    function View({ id }: { id: number }) {
      const { data } = useSuspenseQuery({ queryKey: ["shared"], queryFn });
      return <span>{`${data}-${id}`}</span>;
    }

    setup(client, (
      <>
        <View id={1} />
        <View id={2} />
      </>
    ));
    await waitFor(() => expect(screen.getByText("shared-2")).toBeTruthy());
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("throws a failed first load to the error boundary, and retries after a reset", async () => {
    const client = new QueryClient();
    let fail = true;
    const queryFn = vi.fn(async () => {
      if (fail) throw new Error("nope");
      return "recovered";
    });
    // React logs caught render errors; keep the test output readable.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    function View() {
      const { data } = useSuspenseQuery({ queryKey: ["err"], queryFn, retry: false });
      return <span>{data}</span>;
    }

    setup(client, <View />, () => client.resetQueries({ queryKey: ["err"] }));
    await waitFor(() => expect(screen.getByText("caught: nope")).toBeTruthy());

    fail = false;
    act(() => screen.getByText("caught: nope").click());
    await waitFor(() => expect(screen.getByText("recovered")).toBeTruthy());
    consoleError.mockRestore();
  });

  it("keeps showing data when a background refetch fails", async () => {
    const client = new QueryClient();
    client.setQueryData(["bg"], "old");
    const queryFn = vi.fn(async () => {
      throw new Error("bg failure");
    });

    function View() {
      const { data, error } = useSuspenseQuery({ queryKey: ["bg"], queryFn, retry: false });
      return <span>{`${data}${error ? " (refresh failed)" : ""}`}</span>;
    }

    setup(client, <View />);
    expect(screen.getByText("old")).toBeTruthy();

    await act(() => client.invalidateQueries(["bg"]));
    await waitFor(() => expect(screen.getByText("old (refresh failed)")).toBeTruthy());
  });

  it("does not refetch on mount what it just suspended on", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn(async () => "once");

    function View() {
      const { data } = useSuspenseQuery({ queryKey: ["once"], queryFn });
      return <span>{data}</span>;
    }

    setup(client, <View />);
    await waitFor(() => expect(screen.getByText("once")).toBeTruthy());
    await tick(30);
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("honours a client-default staleTime longer than the suspense minimum", async () => {
    const client = new QueryClient({ queries: { staleTime: 60_000 } });
    // Cached 10s ago: fresh under the 60s default, stale under the 1s minimum.
    client.hydrate({
      version: 1,
      savedAt: Date.now(),
      entries: [{ queryKey: ["long"], data: "cached", dataUpdatedAt: Date.now() - 10_000 }],
    });
    const queryFn = vi.fn(async () => "refetched");

    function View() {
      const { data } = useSuspenseQuery({ queryKey: ["long"], queryFn });
      return <span>{data}</span>;
    }

    setup(client, <View />);
    expect(screen.getByText("cached")).toBeTruthy();
    await tick(30);
    expect(queryFn).not.toHaveBeenCalled();
  });

  it("stays suspended while offline, then loads on reconnect", async () => {
    onlineManager.set(false);
    const client = new QueryClient();
    const queryFn = vi.fn(async () => "online now");

    function View() {
      const { data } = useSuspenseQuery({ queryKey: ["offline"], queryFn });
      return <span>{data}</span>;
    }

    setup(client, <View />);
    await tick(30);
    expect(screen.getByText("loading")).toBeTruthy();
    expect(queryFn).not.toHaveBeenCalled();

    act(() => onlineManager.set(true));
    await waitFor(() => expect(screen.getByText("online now")).toBeTruthy());
    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});

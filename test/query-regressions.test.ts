import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import { onlineManager, focusManager } from "../src/query/focus.js";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe("query regressions", () => {
  it("flipping enabled false -> true triggers a fetch", async () => {
    const qc = new QueryClient();
    const queryFn = vi.fn(async () => "data");

    const handle = qc.observe({ queryKey: ["g"], queryFn, enabled: false }, () => {});
    await tick();
    expect(queryFn).not.toHaveBeenCalled();

    handle.setOptions({ queryKey: ["g"], queryFn, enabled: true });
    await tick();

    expect(queryFn).toHaveBeenCalledTimes(1);
    handle.unsubscribe();
  });

  it("a disabled query does not refetch on window focus", async () => {
    const qc = new QueryClient();
    const queryFn = vi.fn(async () => "data");

    const handle = qc.observe({ queryKey: ["e"], queryFn, enabled: false }, () => {});
    await tick();

    focusManager.set(false);
    focusManager.set(true);
    await tick();

    expect(queryFn).not.toHaveBeenCalled();
    handle.unsubscribe();
  });

  it("a settled old fetch does not clear a newer in-flight one", async () => {
    const qc = new QueryClient();
    let calls = 0;
    const gates: Array<() => void> = [];

    const queryFn = vi.fn(() => {
      calls += 1;
      return new Promise<number>((resolve) => gates.push(() => resolve(calls)));
    });
    const options = { queryKey: ["b"], queryFn, retry: false as const };

    const first = qc.fetchQuery(options);
    first.catch(() => undefined);
    await tick(1);

    qc.cancelQueries(["b"]);          // abandons the first
    const second = qc.fetchQuery(options); // starts a second
    second.catch(() => undefined);
    await tick(1);

    gates[0]!();                       // the OLD fetch settles now
    await tick(1);

    // Joining again must reuse the second flight, not start a third.
    const third = qc.fetchQuery(options);
    third.catch(() => undefined);
    await tick(1);

    expect(calls).toBe(2);
    gates.forEach((g) => g());
  });

  it("a mutation paused offline settles once resumed", async () => {
    const qc = new QueryClient();
    const mutationFn = vi.fn(async (n: number) => n * 2);

    onlineManager.set(false);
    const m = qc.mutation({ mutationFn });

    let settled: unknown;
    void m.mutate(21).then((v) => { settled = v; });
    await tick();

    onlineManager.set(true);
    await qc.resumePausedMutations();
    await tick();

    // The original caller's promise must resolve, not hang forever.
    expect(settled).toBe(42);
  });

  it("resumePausedMutations settles even when still offline", async () => {
    const qc = new QueryClient();
    const mutationFn = vi.fn(async (n: number) => n * 2);

    onlineManager.set(false);
    const m = qc.mutation({ mutationFn });

    let settled: unknown;
    void m.mutate(21).then((v) => { settled = v; });
    await tick();
    expect(m.getState().isPaused).toBe(true);

    // Connectivity never came back. Resuming must still settle rather than
    // re-pausing and stranding both promises forever.
    const race = await Promise.race([
      qc.resumePausedMutations().then(() => "settled"),
      tick(150).then(() => "hung"),
    ]);
    onlineManager.set(true);

    expect(race).toBe("settled");
    expect(settled).toBe(42);
    expect(m.getState().isPaused).toBe(false);
  });

  it("destroy releases tracked mutations and listeners", async () => {
    const qc = new QueryClient();
    qc.mutation({ mutationFn: async () => 1 });
    qc.mutation({ mutationFn: async () => 2 });
    qc.setQueryDefaults(["users"], { staleTime: 1000 });
    await qc.fetchQuery({ queryKey: ["x"], queryFn: async () => 1 });

    expect(qc.mutationCount).toBe(2);
    expect(qc.size).toBe(1);

    qc.destroy();

    expect(qc.mutationCount).toBe(0);
    expect(qc.size).toBe(0);
    expect(qc.getQueryDefaults(["users"])).toBeUndefined();
  });

  it("an offline fetch with nothing cached resolves undefined, not a fake value", async () => {
    const qc = new QueryClient();
    const queryFn = vi.fn(async () => "real");

    onlineManager.set(false);
    const data = await qc.fetchQuery<string>({ queryKey: ["cold"], queryFn });
    onlineManager.set(true);

    expect(data).toBeUndefined();
    expect(queryFn).not.toHaveBeenCalled();
    expect(qc.getQueryState(["cold"])?.fetchStatus).toBe("paused");
  });

  it("refetchQueries does not error prefilled cache entries", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["prefilled"], { id: 1 });

    await qc.refetchQueries();
    await tick();

    expect(qc.getQueryState(["prefilled"])?.isError).toBe(false);
    expect(qc.getQueryData(["prefilled"])).toEqual({ id: 1 });
  });

  it("observer.setOptions keeps client defaults (useQuery re-render path)", async () => {
    const qc = new QueryClient({ queries: { staleTime: 60_000 } });
    const queryFn = vi.fn(async () => 1);

    const observer = qc.watchQuery({ queryKey: ["defaults"], queryFn });
    const off = observer.subscribe(() => {});
    await tick();

    // What useQuery does after every commit: pass only the caller's options.
    observer.setOptions({ queryKey: ["defaults"], queryFn });
    await observer.refetch();

    expect(qc.getQueryState(["defaults"])?.isStale).toBe(false);
    off();
  });

  it("observer.setOptions keeps key-prefix defaults", async () => {
    const qc = new QueryClient();
    qc.setQueryDefaults(["users"], { refetchOnWindowFocus: false });
    const queryFn = vi.fn(async () => 1);

    const handle = qc.observe({ queryKey: ["users", 1], queryFn }, () => {});
    await tick();
    handle.setOptions({ queryKey: ["users", 1], queryFn });

    focusManager.set(false);
    focusManager.set(true);
    await tick();

    expect(queryFn).toHaveBeenCalledTimes(1);
    handle.unsubscribe();
  });
});

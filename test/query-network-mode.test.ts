import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "../src/query/client.js";
import { onlineManager, waitForOnline } from "../src/query/focus.js";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

afterEach(() => onlineManager.set(true));

describe("networkMode: offlineFirst", () => {
  it("makes the first attempt while offline", async () => {
    onlineManager.set(false);
    const qc = new QueryClient();
    const queryFn = vi.fn(async () => "from service worker");

    const data = await qc.fetchQuery({ queryKey: ["sw"], queryFn, networkMode: "offlineFirst" });

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(data).toBe("from service worker");
  });

  it("pauses retries while offline and resumes on reconnect", async () => {
    onlineManager.set(false);
    const qc = new QueryClient();
    let calls = 0;
    const queryFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return "fresh";
    });

    const pending = qc.fetchQuery({
      queryKey: ["of"],
      queryFn,
      networkMode: "offlineFirst",
      retryDelay: 0,
    });
    await tick();

    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(qc.getQueryState(["of"])?.fetchStatus).toBe("paused");

    onlineManager.set(true);
    await expect(pending).resolves.toBe("fresh");
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(qc.getQueryState(["of"])?.fetchStatus).toBe("idle");
  });

  it("canceling a paused retry settles the fetch and leaves it idle", async () => {
    onlineManager.set(false);
    const qc = new QueryClient();
    const queryFn = vi.fn(async () => {
      throw new Error("offline");
    });

    const pending = qc.fetchQuery({ queryKey: ["c"], queryFn, networkMode: "offlineFirst", retryDelay: 0 });
    await tick();
    expect(qc.getQueryState(["c"])?.fetchStatus).toBe("paused");

    qc.cancelQueries(["c"]);
    await expect(pending).rejects.toBeDefined();
    expect(qc.getQueryState(["c"])?.fetchStatus).toBe("idle");
  });

  it("does not pause when the first attempt fails while online", async () => {
    const qc = new QueryClient();
    const queryFn = vi.fn(async () => {
      throw new Error("boom");
    });

    await expect(
      qc.fetchQuery({ queryKey: ["on"], queryFn, networkMode: "offlineFirst", retry: 1, retryDelay: 0 }),
    ).rejects.toThrow("boom");
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it("mutations make one attempt, then hold the retry until online", async () => {
    onlineManager.set(false);
    const qc = new QueryClient();
    let calls = 0;
    const mutationFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return "saved";
    });
    const mutation = qc.mutation({ mutationFn, networkMode: "offlineFirst", retry: 1, retryDelay: 0 });

    const pending = mutation.mutate();
    await tick();

    expect(mutationFn).toHaveBeenCalledTimes(1);
    expect(mutation.getState().isPaused).toBe(true);
    // A paused retry is not a queued mutation; it resumes by itself.
    await qc.resumePausedMutations();
    expect(mutationFn).toHaveBeenCalledTimes(1);

    onlineManager.set(true);
    await expect(pending).resolves.toBe("saved");
    expect(mutation.getState().isPaused).toBe(false);
  });
});

describe("networkMode: online", () => {
  it("still pauses before the first attempt", async () => {
    onlineManager.set(false);
    const qc = new QueryClient();
    const queryFn = vi.fn(async () => "x");

    await expect(qc.fetchQuery({ queryKey: ["p"], queryFn })).resolves.toBeUndefined();
    expect(queryFn).not.toHaveBeenCalled();
  });

  it("a retry that comes due offline waits instead of burning the budget", async () => {
    const qc = new QueryClient();
    let calls = 0;
    const queryFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        onlineManager.set(false); // connection drops mid-flight
        throw new Error("dropped");
      }
      return "ok";
    });

    const pending = qc.fetchQuery({ queryKey: ["drop"], queryFn, retry: 1, retryDelay: 0 });
    await tick();
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(qc.getQueryState(["drop"])?.fetchStatus).toBe("paused");

    onlineManager.set(true);
    await expect(pending).resolves.toBe("ok");
  });
});

describe("networkMode: always", () => {
  it("retries straight through while offline", async () => {
    onlineManager.set(false);
    const qc = new QueryClient();
    let calls = 0;
    const queryFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("x");
      return "local";
    });

    await expect(
      qc.fetchQuery({ queryKey: ["al"], queryFn, networkMode: "always", retryDelay: 0 }),
    ).resolves.toBe("local");
  });
});

describe("waitForOnline", () => {
  it("resolves immediately when online", async () => {
    await expect(waitForOnline()).resolves.toBeUndefined();
  });

  it("rejects with the abort reason while waiting", async () => {
    onlineManager.set(false);
    const controller = new AbortController();
    const waiting = waitForOnline(controller.signal);
    controller.abort("stop");
    await expect(waiting).rejects.toBe("stop");
  });
});

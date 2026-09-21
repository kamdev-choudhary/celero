import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.js";
import { CircuitBreaker, defaultBreakerKey, defaultIsFailure } from "../src/core/breaker.js";
import { CircuitOpenError, ErrorCode, isCircuitOpenError } from "../src/errors.js";
import type { ResolvedRequest } from "../src/types.js";
import { jsonResponse, mockFetch } from "./helpers.js";

const fast = { failureThreshold: 2, resetTimeout: 50 } as const;

describe("CircuitBreaker", () => {
  it("opens after the failure threshold", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 3 });

    breaker.recordFailure("a");
    breaker.recordFailure("a");
    expect(breaker.stateOf("a")).toBe("closed");

    breaker.recordFailure("a");
    expect(breaker.stateOf("a")).toBe("open");
  });

  it("keeps circuits independent", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1 });
    breaker.recordFailure("a");

    expect(breaker.stateOf("a")).toBe("open");
    expect(breaker.stateOf("b")).toBe("closed");
  });

  it("resets the failure count on success", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 2 });
    breaker.recordFailure("a");
    breaker.recordSuccess("a");
    breaker.recordFailure("a");

    expect(breaker.stateOf("a")).toBe("closed");
  });

  it("half-opens once the reset timeout elapses", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 1000 });
    const start = Date.now();
    breaker.recordFailure("a", start);

    expect(() => breaker.assertClosed("a", undefined, start + 500)).toThrow(CircuitOpenError);

    breaker.assertClosed("a", undefined, start + 1001);
    expect(breaker.stateOf("a")).toBe("half-open");
  });

  it("closes again after enough successful probes", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 0, successThreshold: 2 });
    breaker.recordFailure("a");
    breaker.assertClosed("a", undefined, Date.now() + 1);

    breaker.recordSuccess("a");
    expect(breaker.stateOf("a")).toBe("half-open");

    breaker.recordSuccess("a");
    expect(breaker.stateOf("a")).toBe("closed");
  });

  it("re-opens immediately when a probe fails", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 5, resetTimeout: 0 });
    for (let i = 0; i < 5; i++) breaker.recordFailure("a");
    breaker.assertClosed("a", undefined, Date.now() + 1);
    expect(breaker.stateOf("a")).toBe("half-open");

    // One failed probe is enough; no need to count to the threshold again.
    breaker.recordFailure("a");
    expect(breaker.stateOf("a")).toBe("open");
  });

  it("reports state changes", () => {
    const onStateChange = vi.fn();
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 0, onStateChange });

    breaker.recordFailure("a");
    expect(onStateChange).toHaveBeenCalledWith("open", "a");
  });

  it("reset() closes every circuit", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1 });
    breaker.recordFailure("a");
    breaker.reset();
    expect(breaker.stateOf("a")).toBe("closed");
  });
});

describe("defaultIsFailure", () => {
  it("counts 5xx, timeouts and transport errors", () => {
    expect(defaultIsFailure(new Error("boom"))).toBe(true);
  });

  it("does not count a 4xx against the circuit", async () => {
    const fetch = mockFetch(jsonResponse({ message: "bad" }, { status: 400 }));
    const api = createClient({ baseURL: "https://api.test", fetch });
    const error = await api.get("/x").catch((e: unknown) => e);

    // The caller sent something wrong; the server is healthy.
    expect(defaultIsFailure(error)).toBe(false);
  });
});

describe("defaultBreakerKey", () => {
  it("groups by origin", () => {
    const request = { url: "https://api.test/users/1" } as ResolvedRequest;
    expect(defaultBreakerKey(request)).toBe("https://api.test");
  });

  it("falls back to the raw URL when it cannot be parsed", () => {
    const request = { url: "/relative" } as ResolvedRequest;
    expect(defaultBreakerKey(request)).toBe("/relative");
  });
});

describe("breaker integration", () => {
  it("fails fast once open, without touching the network", async () => {
    const fetch = mockFetch(jsonResponse({ message: "down" }, { status: 500 }));
    const api = createClient({ baseURL: "https://api.test", fetch, breaker: fast });

    await api.get("/a").catch(() => undefined);
    await api.get("/a").catch(() => undefined);
    expect(fetch.calls).toHaveLength(2);

    const error = await api.get("/a").catch((e: unknown) => e);

    expect(isCircuitOpenError(error)).toBe(true);
    expect((error as CircuitOpenError).code).toBe(ErrorCode.CircuitOpen);
    expect((error as CircuitOpenError).circuitKey).toBe("https://api.test");
    expect(fetch.calls).toHaveLength(2); // no third request was attempted
  });

  it("does not trip on 4xx", async () => {
    const fetch = mockFetch(jsonResponse({ message: "nope" }, { status: 404 }));
    const api = createClient({ baseURL: "https://api.test", fetch, breaker: fast });

    for (let i = 0; i < 5; i++) await api.get("/a").catch(() => undefined);

    expect(api.breaker.stateOf("https://api.test")).toBe("closed");
    expect(fetch.calls).toHaveLength(5);
  });

  it("recovers after the cooldown", async () => {
    const fetch = mockFetch(
      jsonResponse({}, { status: 500 }),
      jsonResponse({}, { status: 500 }),
      jsonResponse({ ok: true }),
    );
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      breaker: { failureThreshold: 2, resetTimeout: 10 },
    });

    await api.get("/a").catch(() => undefined);
    await api.get("/a").catch(() => undefined);
    expect(api.breaker.stateOf("https://api.test")).toBe("open");

    await new Promise((resolve) => setTimeout(resolve, 20));

    const response = await api.get("/a");
    expect(response.data).toEqual({ ok: true });
    expect(api.breaker.stateOf("https://api.test")).toBe("closed");
  });

  it("keeps separate origins independent", async () => {
    const fetch = mockFetch(async (): Promise<Response> => jsonResponse({}, { status: 500 }));
    const api = createClient({ fetch, breaker: fast });

    await api.get("https://bad.test/x").catch(() => undefined);
    await api.get("https://bad.test/x").catch(() => undefined);

    expect(api.breaker.stateOf("https://bad.test")).toBe("open");
    expect(api.breaker.stateOf("https://good.test")).toBe("closed");
  });

  it("shares circuit state across extended clients", async () => {
    const fetch = mockFetch(jsonResponse({}, { status: 500 }));
    const root = createClient({ baseURL: "https://api.test", fetch, breaker: fast });
    const child = root.extend({ headers: { "x-scope": "child" } });

    await root.get("/a").catch(() => undefined);
    await child.get("/a").catch(() => undefined);

    // A failing origin is a global fact, not a per-client one.
    expect(child.breaker.stateOf("https://api.test")).toBe("open");
    expect(root.breaker.stateOf("https://api.test")).toBe("open");
  });

  it("is off by default", async () => {
    const fetch = mockFetch(jsonResponse({}, { status: 500 }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    for (let i = 0; i < 6; i++) await api.get("/a").catch(() => undefined);

    expect(fetch.calls).toHaveLength(6);
  });

  it("reset() reopens the client for traffic", async () => {
    const fetch = mockFetch(jsonResponse({}, { status: 500 }));
    const api = createClient({ baseURL: "https://api.test", fetch, breaker: fast });

    await api.get("/a").catch(() => undefined);
    await api.get("/a").catch(() => undefined);
    expect(api.breaker.stateOf("https://api.test")).toBe("open");

    api.breaker.reset();
    expect(api.breaker.stateOf("https://api.test")).toBe("closed");
  });
});

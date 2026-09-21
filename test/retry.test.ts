import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.js";
import {
  computeBackoff,
  parseRetryAfter,
  resolveRetryOptions,
} from "../src/core/retry.js";
import type { RetryContext } from "../src/types.js";
import { jsonResponse, mockFetch } from "./helpers.js";

/** Retry policy with the waiting taken out, so tests stay fast and deterministic. */
const instant = { delay: 0, jitter: false, respectRetryAfter: false } as const;

describe("parseRetryAfter", () => {
  it("reads a delay in seconds", () => {
    expect(parseRetryAfter("2")).toBe(2000);
    expect(parseRetryAfter("0")).toBe(0);
  });

  it("reads an HTTP date", () => {
    const now = Date.parse("2024-01-01T00:00:00.000Z");
    expect(parseRetryAfter("Mon, 01 Jan 2024 00:00:05 GMT", now)).toBe(5000);
  });

  it("clamps a date in the past to zero", () => {
    const now = Date.parse("2024-01-01T00:00:10.000Z");
    expect(parseRetryAfter("Mon, 01 Jan 2024 00:00:05 GMT", now)).toBe(0);
  });

  it("returns undefined for a missing or unparseable header", () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("soon please")).toBeUndefined();
  });
});

describe("computeBackoff", () => {
  const policy = resolveRetryOptions({ delay: 100, jitter: false, backoffFactor: 2 });

  it("grows exponentially", () => {
    expect(computeBackoff(1, policy)).toBe(100);
    expect(computeBackoff(2, policy)).toBe(200);
    expect(computeBackoff(3, policy)).toBe(400);
  });

  it("caps at maxDelay", () => {
    const capped = resolveRetryOptions({ delay: 100, jitter: false, maxDelay: 250 });
    expect(computeBackoff(5, capped)).toBe(250);
  });

  it("stays within the cap when jitter is on", () => {
    const jittered = resolveRetryOptions({ delay: 100, jitter: true });
    for (let i = 0; i < 50; i++) {
      const delay = computeBackoff(3, jittered);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(400);
    }
  });

  it("prefers Retry-After when it is respected", () => {
    const respecting = resolveRetryOptions({ delay: 100, respectRetryAfter: true });
    expect(computeBackoff(1, respecting, 5000)).toBe(5000);

    const ignoring = resolveRetryOptions({ delay: 100, jitter: false, respectRetryAfter: false });
    expect(computeBackoff(1, ignoring, 5000)).toBe(100);
  });
});

describe("retry behaviour", () => {
  it("retries a retryable status and returns the eventual success", async () => {
    const fetch = mockFetch(
      jsonResponse({ error: "busy" }, { status: 503 }),
      jsonResponse({ error: "busy" }, { status: 503 }),
      jsonResponse({ ok: true }),
    );
    const api = createClient({
      baseURL: "https://api.example.com",
      fetch,
      retry: { attempts: 2, ...instant },
    });

    const response = await api.get("/x");

    expect(fetch.calls).toHaveLength(3);
    expect(response.data).toEqual({ ok: true });
    expect(response.request.attempt).toBe(3);
  });

  it("gives up after the configured attempts and throws the last failure", async () => {
    const fetch = mockFetch(jsonResponse({ error: "down" }, { status: 500 }));
    const api = createClient({
      baseURL: "https://api.example.com",
      fetch,
      retry: { attempts: 2, ...instant },
    });

    const error = await api.get("/x").catch((e: unknown) => e);

    expect(fetch.calls).toHaveLength(3);
    expect(error).toMatchObject({ name: "HttpError", status: 500 });
  });

  it("retries transport failures", async () => {
    const fetch = mockFetch(new TypeError("fetch failed"), jsonResponse({ ok: true }));
    const api = createClient({ fetch, retry: { attempts: 1, ...instant } });

    const response = await api.get("https://api.example.com/x");

    expect(fetch.calls).toHaveLength(2);
    expect(response.data).toEqual({ ok: true });
  });

  it("does not retry a status outside the retryable set", async () => {
    const fetch = mockFetch(jsonResponse({ error: "bad request" }, { status: 400 }));
    const api = createClient({ fetch, retry: { attempts: 3, ...instant } });

    await api.get("https://api.example.com/x").catch(() => undefined);

    expect(fetch.calls).toHaveLength(1);
  });

  it("does not retry POST by default", async () => {
    const fetch = mockFetch(jsonResponse({ error: "down" }, { status: 503 }));
    const api = createClient({ fetch, retry: { attempts: 3, ...instant } });

    await api.post("https://api.example.com/x", { a: 1 }).catch(() => undefined);

    expect(fetch.calls).toHaveLength(1);
  });

  it("retries POST when the caller opts in", async () => {
    const fetch = mockFetch(
      jsonResponse({ error: "down" }, { status: 503 }),
      jsonResponse({ ok: true }),
    );
    const api = createClient({
      fetch,
      retry: { attempts: 2, methods: ["POST"], ...instant },
    });

    const response = await api.post("https://api.example.com/x", { a: 1 });

    expect(fetch.calls).toHaveLength(2);
    expect(response.data).toEqual({ ok: true });
  });

  it("honours a custom shouldRetry", async () => {
    const fetch = mockFetch(
      jsonResponse({ error: "teapot" }, { status: 418 }),
      jsonResponse({ ok: true }),
    );
    const api = createClient({
      fetch,
      retry: {
        attempts: 3,
        ...instant,
        shouldRetry: (context: RetryContext) => context.response?.status === 418,
      },
    });

    const response = await api.get("https://api.example.com/x");

    expect(fetch.calls).toHaveLength(2);
    expect(response.data).toEqual({ ok: true });
  });

  it("reports every retry through onRetry", async () => {
    const onRetry = vi.fn();
    const fetch = mockFetch(
      jsonResponse({}, { status: 503 }),
      jsonResponse({}, { status: 503 }),
      jsonResponse({ ok: true }),
    );
    const api = createClient({
      baseURL: "https://api.example.com",
      fetch,
      retry: { attempts: 2, ...instant, onRetry },
    });

    await api.get("/x");

    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(onRetry.mock.calls[0]![0]).toMatchObject({ attempt: 1, maxAttempts: 3 });
    expect(onRetry.mock.calls[1]![0]).toMatchObject({ attempt: 2, maxAttempts: 3 });
  });

  it("accepts a bare number as shorthand", async () => {
    const fetch = mockFetch(jsonResponse({}, { status: 503 }));
    const api = createClient({ fetch, retry: 2, timeout: 0 });

    await api
      .get("https://api.example.com/x", { retry: { attempts: 2, ...instant } })
      .catch(() => undefined);

    expect(fetch.calls).toHaveLength(3);
  });

  it("is off by default", async () => {
    const fetch = mockFetch(jsonResponse({}, { status: 503 }));
    const api = createClient({ fetch });

    await api.get("https://api.example.com/x").catch(() => undefined);

    expect(fetch.calls).toHaveLength(1);
  });

  it("stops retrying when the caller aborts mid-backoff", async () => {
    const controller = new AbortController();
    const fetch = mockFetch(jsonResponse({}, { status: 503 }));
    const api = createClient({
      fetch,
      retry: { attempts: 5, delay: 50, jitter: false },
    });

    const pending = api.get("https://api.example.com/x", { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);

    const error = await pending.catch((e: unknown) => e);

    expect(error).toMatchObject({ name: "CanceledError" });
    expect(fetch.calls.length).toBeLessThan(6);
  });
});

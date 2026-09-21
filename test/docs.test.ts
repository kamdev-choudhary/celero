/**
 * Executable checks for the patterns documented in README.md and docs/recipes.md.
 *
 * Documentation that is never run rots silently; these keep the recipes honest.
 */
import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.js";
import { isCanceledError, isHttpError } from "../src/errors.js";
import { headerOf, jsonResponse, mockFetch } from "./helpers.js";

const instant = { delay: 0, jitter: false } as const;

describe("recipe: bearer auth with token refresh", () => {
  it("refreshes once on 401 and replays the request", async () => {
    const refresh = vi.fn(async () => "fresh-token");
    let token = "stale-token";

    const fetch = mockFetch(() =>
      token === "fresh-token"
        ? jsonResponse({ id: 1, name: "Ada" })
        : jsonResponse({ message: "expired" }, { status: 401 }),
    );

    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.request.use((request) => {
      request.headers["authorization"] = `Bearer ${token}`;
      return request;
    });

    let refreshing: Promise<string> | null = null;

    api.interceptors.response.use(undefined, async (error) => {
      if (!isHttpError(error) || error.status !== 401) throw error;

      const failed = error.request;
      if (!failed || failed.meta.retried) throw error;

      refreshing ??= refresh().finally(() => {
        refreshing = null;
      });
      token = await refreshing;

      return api.request(failed.url, {
        ...failed.options,
        headers: { ...failed.headers, authorization: `Bearer ${token}` },
        meta: { ...failed.meta, retried: true },
      });
    });

    const response = await api.get<{ id: number }>("/users/1");

    expect(response.data).toEqual({ id: 1, name: "Ada" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetch.calls).toHaveLength(2);
    expect(headerOf(fetch.calls[0]!, "authorization")).toBe("Bearer stale-token");
    expect(headerOf(fetch.calls[1]!, "authorization")).toBe("Bearer fresh-token");
  });

  it("does not loop forever when the replay also 401s", async () => {
    const fetch = mockFetch(jsonResponse({ message: "expired" }, { status: 401 }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.response.use(undefined, async (error) => {
      if (!isHttpError(error) || error.status !== 401) throw error;
      const failed = error.request;
      if (!failed || failed.meta.retried) throw error;

      return api.request(failed.url, {
        ...failed.options,
        meta: { ...failed.meta, retried: true },
      });
    });

    await expect(api.get("/users/1")).rejects.toMatchObject({ name: "HttpError" });
    expect(fetch.calls).toHaveLength(2);
  });

  it("refreshes once for a burst of concurrent 401s", async () => {
    const refresh = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return "fresh-token";
    });
    let token = "stale-token";

    const fetch = mockFetch(() =>
      token === "fresh-token" ? jsonResponse({ ok: true }) : jsonResponse({}, { status: 401 }),
    );
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    let refreshing: Promise<string> | null = null;

    api.interceptors.response.use(undefined, async (error) => {
      if (!isHttpError(error) || error.status !== 401) throw error;
      const failed = error.request;
      if (!failed || failed.meta.retried) throw error;

      refreshing ??= refresh().finally(() => {
        refreshing = null;
      });
      token = await refreshing;

      return api.request(failed.url, {
        ...failed.options,
        meta: { ...failed.meta, retried: true },
      });
    });

    const results = await Promise.all([api.get("/a"), api.get("/b"), api.get("/c")]);

    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("recipe: unwrapping an envelope", () => {
  it("applies a client-wide transformResponse", async () => {
    const fetch = mockFetch(jsonResponse({ data: { id: 1 }, meta: { page: 1 } }));
    const api = createClient({
      baseURL: "https://api.example.com",
      fetch,
      transformResponse: (raw) => (raw as { data: unknown }).data,
    });

    const response = await api.get<{ id: number }>("/users/1");

    expect(response.data).toEqual({ id: 1 });
  });
});

describe("recipe: cancelling stale requests", () => {
  it("aborts the previous request when a new one starts", async () => {
    const api = createClient({
      baseURL: "https://api.example.com",
      fetch: async (url, init) => {
        if (url.includes("slow")) {
          return await new Promise<Response>((_, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          });
        }
        return jsonResponse({ results: [] });
      },
    });

    let inFlight: AbortController | null = null;

    const search = async (path: string) => {
      inFlight?.abort();
      const controller = (inFlight = new AbortController());
      try {
        return await api.get(path, { signal: controller.signal });
      } catch (error) {
        if (isCanceledError(error)) return null;
        throw error;
      }
    };

    const stale = search("/slow");
    const fresh = search("/fast");

    expect(await stale).toBeNull();
    expect((await fresh)?.status).toBe(200);
  });
});

describe("recipe: idempotent POST retries", () => {
  it("reuses one idempotency key across retries", async () => {
    const fetch = mockFetch(
      jsonResponse({ error: "unavailable" }, { status: 503 }),
      jsonResponse({ id: "pay_1" }),
    );
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const key = "key-generated-once";
    const response = await api.post<{ id: string }>(
      "/payments",
      { amount: 100 },
      {
        headers: { "idempotency-key": key },
        retry: { attempts: 3, methods: ["POST"], ...instant },
      },
    );

    expect(fetch.calls).toHaveLength(2);
    expect(headerOf(fetch.calls[0]!, "idempotency-key")).toBe(key);
    expect(headerOf(fetch.calls[1]!, "idempotency-key")).toBe(key);
    expect(response.data).toEqual({ id: "pay_1" });
  });
});

describe("recipe: per-environment clients", () => {
  it("shares base interceptors and merges retry policies", async () => {
    const fetch = mockFetch(jsonResponse({}, { status: 503 }));
    const base = createClient({
      baseURL: "https://api.example.com",
      fetch,
      retry: { attempts: 1, ...instant },
    });
    base.interceptors.request.use((request) => {
      request.headers["authorization"] = "Bearer shared";
      return request;
    });

    const billing = base.extend({
      headers: { "x-scope": "billing" },
      retry: { attempts: 2 }, // merges with the parent's delay/jitter
    });

    await billing.get("/invoices").catch(() => undefined);

    expect(fetch.calls).toHaveLength(3); // 1 + 2 retries
    expect(headerOf(fetch.calls[0]!, "authorization")).toBe("Bearer shared");
    expect(headerOf(fetch.calls[0]!, "x-scope")).toBe("billing");
  });
});

describe("recipe: logging and metrics", () => {
  it("carries timing data through meta", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.request.use((request) => {
      request.meta.startedAt = 1_000;
      return request;
    });

    const response = await api.get("/x");

    expect(response.request.meta.startedAt).toBe(1_000);
    expect(headerOf(fetch.calls[0]!, "x-started-at")).toBeUndefined(); // meta never ships
  });
});

describe("recipe: rate limits", () => {
  it("prefers Retry-After over the configured backoff", async () => {
    const delays: number[] = [];
    // 50ms keeps the test fast while still proving Retry-After wins over the
    // 10s delay the policy would otherwise have used.
    const fetch = mockFetch(
      jsonResponse({}, { status: 429, headers: { "retry-after": "0.05" } }),
      jsonResponse({ ok: true }),
    );
    const api = createClient({
      baseURL: "https://api.example.com",
      fetch,
      retry: {
        attempts: 2,
        statusCodes: [429],
        delay: 10_000,
        onRetry: ({ delay }) => {
          delays.push(delay);
        },
      },
    });

    const response = await api.get("/x");

    expect(response.data).toEqual({ ok: true });
    expect(delays).toEqual([50]);
    expect(fetch.calls).toHaveLength(2);
  });
});

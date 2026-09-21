import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import { ConfigError, ErrorCode } from "../src/errors.js";
import { defaultValidateStatus, mergeOptions } from "../src/core/config.js";
import { jsonResponse, mockFetch } from "./helpers.js";

describe("fetch resolution", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("throws a ConfigError when no fetch is available", async () => {
    // @ts-expect-error -- simulating a runtime without global fetch
    globalThis.fetch = undefined;
    const api = createClient({ baseURL: "https://api.example.com" });

    const error = await api.get("/x").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).code).toBe(ErrorCode.Config);
    expect((error as ConfigError).message).toMatch(/No fetch implementation/);
  });

  it("resolves the global fetch per request, not at construction", async () => {
    // @ts-expect-error -- absent when the client is created
    globalThis.fetch = undefined;
    const api = createClient({ baseURL: "https://api.example.com" });

    globalThis.fetch = mockFetch(jsonResponse({ ok: true })) as unknown as typeof fetch;

    await expect(api.get("/x").then((r) => r.data)).resolves.toEqual({ ok: true });
  });
});

describe("RequestInit passthrough", () => {
  it("forwards standard fetch options", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({
      fetch,
      credentials: "include",
      mode: "cors",
      cache: "no-store",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      keepalive: true,
    });

    await api.get("https://api.example.com/x", { integrity: "sha256-abc" });

    expect(fetch.calls[0]!.init).toMatchObject({
      credentials: "include",
      mode: "cors",
      cache: "no-store",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      keepalive: true,
      integrity: "sha256-abc",
    });
  });

  it("spreads runtime-specific fetchOptions into the init", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ fetch, fetchOptions: { cf: { cacheTtl: 300 } } });

    await api.get("https://api.example.com/x", {
      fetchOptions: { cf: { cacheEverything: true } },
    });

    expect(fetch.calls[0]!.init).toMatchObject({ cf: { cacheEverything: true } });
  });

  it("omits options that were never set", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ fetch });

    await api.get("https://api.example.com/x");

    expect(fetch.calls[0]!.init).not.toHaveProperty("credentials");
    expect(fetch.calls[0]!.init).not.toHaveProperty("mode");
  });
});

describe("mergeOptions", () => {
  it("merges headers, meta and fetchOptions but replaces scalars", () => {
    const merged = mergeOptions(
      { timeout: 1000, headers: { a: "1" }, meta: { x: 1 }, fetchOptions: { p: 1 } },
      { timeout: 2000, headers: { b: "2" }, meta: { y: 2 }, fetchOptions: { q: 2 } },
    );

    expect(merged.timeout).toBe(2000);
    expect(merged.headers).toEqual({ a: "1", b: "2" });
    expect(merged.meta).toEqual({ x: 1, y: 2 });
    expect(merged.fetchOptions).toEqual({ p: 1, q: 2 });
  });

  it("merges two retry policy objects field by field", () => {
    const merged = mergeOptions({ retry: { attempts: 1, delay: 50 } }, { retry: { attempts: 5 } });
    expect(merged.retry).toEqual({ attempts: 5, delay: 50 });
  });

  it("lets a non-object retry value replace a policy outright", () => {
    expect(mergeOptions({ retry: { attempts: 3 } }, { retry: false }).retry).toBe(false);
    expect(mergeOptions({ retry: { attempts: 3 } }, { retry: 1 }).retry).toBe(1);
  });

  it("keeps the base retry when the override omits it", () => {
    expect(mergeOptions({ retry: 2 }, {}).retry).toBe(2);
  });
});

describe("defaultValidateStatus", () => {
  it("accepts only 2xx", () => {
    expect(defaultValidateStatus(200)).toBe(true);
    expect(defaultValidateStatus(299)).toBe(true);
    expect(defaultValidateStatus(199)).toBe(false);
    expect(defaultValidateStatus(300)).toBe(false);
    expect(defaultValidateStatus(404)).toBe(false);
  });
});

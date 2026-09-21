import { afterEach, describe, expect, it } from "vitest";
import celero, { celero as named, createClient } from "../src/index.js";
import { jsonResponse, mockFetch } from "./helpers.js";

describe("default export", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    celero.interceptors.request.clear();
  });

  it("works without any setup, like axios", async () => {
    globalThis.fetch = mockFetch(jsonResponse({ id: 1 })) as unknown as typeof globalThis.fetch;

    const { data } = await celero.get<{ id: number }>("https://api.example.com/users/1");

    expect(data).toEqual({ id: 1 });
  });

  it("is the same instance as the named export", () => {
    expect(celero).toBe(named);
  });

  it("exposes every client method", () => {
    for (const method of ["get", "post", "put", "patch", "delete", "head", "options", "sse", "ndjson", "request", "extend"] as const) {
      expect(typeof celero[method]).toBe("function");
    }
  });

  it("shares state globally, unlike a created client", async () => {
    const fetch = mockFetch(jsonResponse({}), jsonResponse({}));
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch;

    celero.interceptors.request.use((request) => {
      request.headers["x-global"] = "1";
      return request;
    });

    const scoped = createClient();
    await celero.get("https://api.example.com/a");
    await scoped.get("https://api.example.com/b");

    // The interceptor is on the shared singleton only.
    expect((fetch.calls[0]!.init.headers as Record<string, string>)["x-global"]).toBe("1");
    expect((fetch.calls[1]!.init.headers as Record<string, string>)["x-global"]).toBeUndefined();
  });

  it("can be given defaults via extend", async () => {
    const fetch = mockFetch(jsonResponse({ ok: true }));
    const api = celero.extend({ baseURL: "https://api.example.com", fetch });

    const { data } = await api.get("/users");

    expect(fetch.calls[0]!.url).toBe("https://api.example.com/users");
    expect(data).toEqual({ ok: true });
  });
});

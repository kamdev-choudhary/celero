import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.js";
import { isHttpError } from "../src/errors.js";
import type { FetchFlowResponse } from "../src/types.js";
import { headerOf, jsonResponse, mockFetch } from "./helpers.js";

describe("request interceptors", () => {
  it("can add headers before dispatch", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.request.use((request) => {
      request.headers["authorization"] = "Bearer token";
      return request;
    });

    await api.get("/x");

    expect(headerOf(fetch.calls[0]!, "authorization")).toBe("Bearer token");
  });

  it("supports async handlers", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.request.use(async (request) => {
      await Promise.resolve();
      request.headers["x-async"] = "1";
      return request;
    });

    await api.get("/x");

    expect(headerOf(fetch.calls[0]!, "x-async")).toBe("1");
  });

  it("runs handlers in registration order", async () => {
    const order: string[] = [];
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.request.use((request) => {
      order.push("first");
      return request;
    });
    api.interceptors.request.use((request) => {
      order.push("second");
      return request;
    });

    await api.get("/x");

    expect(order).toEqual(["first", "second"]);
  });

  it("can reject a request before it is sent", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.request.use(() => {
      throw new Error("blocked by policy");
    });

    await expect(api.get("/x")).rejects.toThrow("blocked by policy");
    expect(fetch.calls).toHaveLength(0);
  });

  it("stops running once ejected", async () => {
    const handler = vi.fn();
    const fetch = mockFetch(jsonResponse({}), jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const id = api.interceptors.request.use((request) => {
      handler(request.url);
      return request;
    });

    await api.get("/a");
    api.interceptors.request.eject(id);
    await api.get("/b");

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("keeps ids stable after an ejection", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const first = api.interceptors.request.use((request) => request);
    const second = api.interceptors.request.use((request) => {
      request.headers["x-second"] = "1";
      return request;
    });

    api.interceptors.request.eject(first);
    await api.get("/x");

    expect(second).toBe(1);
    expect(headerOf(fetch.calls[0]!, "x-second")).toBe("1");
  });
});

describe("response interceptors", () => {
  it("can reshape the response", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1 }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.response.use((response) => ({
      ...response,
      data: { wrapped: response.data },
    }));

    const response = await api.get("/x");

    expect(response.data).toEqual({ wrapped: { id: 1 } });
  });

  it("sees errors through the rejection handler", async () => {
    const seen: unknown[] = [];
    const fetch = mockFetch(jsonResponse({ message: "nope" }, { status: 401 }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.response.use(undefined, (error) => {
      seen.push(error);
      throw error;
    });

    await api.get("/x").catch(() => undefined);

    expect(seen).toHaveLength(1);
    expect(isHttpError(seen[0])).toBe(true);
  });

  it("can recover from an error by returning a response", async () => {
    const fetch = mockFetch(jsonResponse({ message: "nope" }, { status: 404 }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.response.use(undefined, () => {
      return { data: { fallback: true } } as unknown as FetchFlowResponse;
    });

    const response = await api.get("/x");

    expect(response.data).toEqual({ fallback: true });
  });

  it("clear() removes every handler", async () => {
    const handler = vi.fn((response: FetchFlowResponse) => response);
    const fetch = mockFetch(jsonResponse({}), jsonResponse({}));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    api.interceptors.response.use(handler);
    await api.get("/a");

    api.interceptors.response.clear();
    await api.get("/b");

    expect(handler).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import {
  CanceledError,
  ErrorCode,
  HttpError,
  NetworkError,
  ParseError,
  TimeoutError,
  isCanceledError,
  isFetchFlowError,
  isHttpError,
  isNetworkError,
  isTimeoutError,
} from "../src/errors.js";
import { jsonResponse, mockFetch } from "./helpers.js";

describe("HttpError", () => {
  it("is thrown for a non-2xx status and carries the parsed body", async () => {
    const fetch = mockFetch(
      jsonResponse({ message: "Not found", code: "user_missing" }, { status: 404 }),
    );
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const error = await api.get("/users/9").catch((e: unknown) => e);

    expect(isHttpError(error)).toBe(true);
    expect(isFetchFlowError(error)).toBe(true);
    const httpError = error as HttpError<{ message: string; code: string }>;
    expect(httpError.status).toBe(404);
    expect(httpError.code).toBe(ErrorCode.HttpStatus);
    expect(httpError.response.data).toEqual({ message: "Not found", code: "user_missing" });
    expect(httpError.response.ok).toBe(false);
    expect(httpError.request?.url).toBe("https://api.example.com/users/9");
  });

  it("serializes to a log-friendly object", async () => {
    const fetch = mockFetch(jsonResponse({ message: "boom" }, { status: 500 }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const error = (await api.get("/x").catch((e: unknown) => e)) as HttpError;

    expect(error.toJSON()).toMatchObject({
      name: "HttpError",
      code: ErrorCode.HttpStatus,
      status: 500,
      method: "GET",
      url: "https://api.example.com/x",
    });
  });

  it("respects a custom validateStatus", async () => {
    const fetch = mockFetch(jsonResponse({ ok: false }, { status: 404 }));
    const api = createClient({ fetch, validateStatus: (status) => status < 500 });

    const response = await api.get("https://api.example.com/x");

    expect(response.status).toBe(404);
    expect(response.ok).toBe(true);
  });

  it("never throws on status when validateStatus is null", async () => {
    const fetch = mockFetch(jsonResponse({}, { status: 503 }));
    const api = createClient({ fetch, validateStatus: null });

    await expect(api.get("https://api.example.com/x")).resolves.toMatchObject({ status: 503 });
  });
});

describe("NetworkError", () => {
  it("wraps a transport failure", async () => {
    const fetch = mockFetch(new TypeError("fetch failed"));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const error = await api.get("/x").catch((e: unknown) => e);

    expect(isNetworkError(error)).toBe(true);
    expect((error as NetworkError).code).toBe(ErrorCode.Network);
    expect((error as NetworkError).cause).toBeInstanceOf(TypeError);
  });
});

describe("TimeoutError", () => {
  it("is thrown when the request outlives its timeout", async () => {
    const fetch = mockFetch(() => new Promise<Response>(() => {}));
    const api = createClient({ baseURL: "https://api.example.com", fetch, timeout: 20 });

    const error = await api.get("/slow").catch((e: unknown) => e);

    expect(isTimeoutError(error)).toBe(true);
    expect((error as TimeoutError).timeout).toBe(20);
    expect((error as TimeoutError).code).toBe(ErrorCode.Timeout);
  });

  it("aborts the underlying fetch", async () => {
    let observed: AbortSignal | undefined;
    const fetch = mockFetch();
    const api = createClient({
      fetch: (url, init) => {
        observed = init.signal ?? undefined;
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      },
      timeout: 20,
    });

    await api.get("https://api.example.com/slow").catch(() => undefined);

    expect(observed?.aborted).toBe(true);
    expect(fetch.calls).toHaveLength(0);
  });
});

describe("CanceledError", () => {
  it("is thrown when the caller's signal fires", async () => {
    const controller = new AbortController();
    const api = createClient({
      fetch: (_url, init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    });

    const pending = api.get("https://api.example.com/slow", { signal: controller.signal });
    controller.abort();

    const error = await pending.catch((e: unknown) => e);

    expect(isCanceledError(error)).toBe(true);
    expect((error as CanceledError).code).toBe(ErrorCode.Canceled);
  });

  it("rejects immediately for an already-aborted signal", async () => {
    const api = createClient({ fetch: mockFetch(jsonResponse({})) });

    const error = await api
      .get("https://api.example.com/x", { signal: AbortSignal.abort() })
      .catch((e: unknown) => e);

    expect(isCanceledError(error)).toBe(true);
  });
});

describe("ParseError", () => {
  it("is thrown when the body does not match the requested type", async () => {
    const fetch = mockFetch(
      new Response("not json at all", { headers: { "content-type": "application/json" } }),
    );
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const error = await api.get("/x").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ParseError);
    expect((error as ParseError).code).toBe(ErrorCode.Parse);
  });
});

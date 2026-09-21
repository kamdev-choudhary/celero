import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.js";
import { isCanceledError } from "../src/errors.js";
import { jsonResponse, mockFetch } from "./helpers.js";

/** Resolves only when released, so overlapping requests are easy to arrange. */
function deferredResponse() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    responder: async () => {
      await gate;
      return jsonResponse({ ok: true });
    },
  };
}

describe("dedup", () => {
  it("coalesces identical concurrent GETs into one request", async () => {
    const { release, responder } = deferredResponse();
    const fetch = mockFetch(responder);
    const api = createClient({ baseURL: "https://api.test", fetch, dedup: true });

    const all = Promise.all([api.get("/users"), api.get("/users"), api.get("/users")]);
    release();
    const results = await all;

    expect(fetch.calls).toHaveLength(1);
    expect(results.every((r) => r.status === 200)).toBe(true);
  });

  it("does not coalesce different URLs", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.test", fetch, dedup: true });

    await Promise.all([api.get("/a"), api.get("/b")]);

    expect(fetch.calls).toHaveLength(2);
  });

  it("does not coalesce requests with different auth", async () => {
    const { release, responder } = deferredResponse();
    const fetch = mockFetch(responder);
    const api = createClient({ baseURL: "https://api.test", fetch, dedup: true });

    const all = Promise.all([
      api.get("/me", { headers: { authorization: "Bearer a" } }),
      api.get("/me", { headers: { authorization: "Bearer b" } }),
    ]);
    release();
    await all;

    // Sharing these would hand one user another user's response.
    expect(fetch.calls).toHaveLength(2);
  });

  it("does not coalesce POSTs by default", async () => {
    const { release, responder } = deferredResponse();
    const fetch = mockFetch(responder);
    const api = createClient({ baseURL: "https://api.test", fetch, dedup: true });

    const all = Promise.all([api.post("/orders", { x: 1 }), api.post("/orders", { x: 1 })]);
    release();
    await all;

    expect(fetch.calls).toHaveLength(2);
  });

  it("issues a fresh request once the first has settled", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.test", fetch, dedup: true });

    await api.get("/users");
    await api.get("/users");

    expect(fetch.calls).toHaveLength(2);
  });

  it("shares a rejection with every joiner", async () => {
    const fetch = mockFetch(jsonResponse({ message: "boom" }, { status: 500 }));
    const api = createClient({ baseURL: "https://api.test", fetch, dedup: true });

    const results = await Promise.allSettled([api.get("/x"), api.get("/x")]);

    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(fetch.calls).toHaveLength(1);
  });

  it("one caller aborting does not cancel the others", async () => {
    const { release, responder } = deferredResponse();
    const fetch = mockFetch(responder);
    const api = createClient({ baseURL: "https://api.test", fetch, dedup: true });

    const controller = new AbortController();
    const leaving = api.get("/users", { signal: controller.signal });
    const staying = api.get("/users");

    controller.abort();
    release();

    await expect(leaving).rejects.toSatisfy(isCanceledError);
    await expect(staying).resolves.toMatchObject({ status: 200 });
    expect(fetch.calls).toHaveLength(1);
  });

  it("aborts the shared request once every caller has left", async () => {
    let observed: AbortSignal | undefined;
    const api = createClient({
      baseURL: "https://api.test",
      dedup: true,
      fetch: (_url, init) => {
        observed = init.signal ?? undefined;
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      },
    });

    const a = new AbortController();
    const b = new AbortController();
    const first = api.get("/users", { signal: a.signal });
    const second = api.get("/users", { signal: b.signal });
    // Attach handlers before aborting, or the rejections are briefly unhandled.
    const settled = Promise.allSettled([first, second]);

    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

    a.abort();
    await tick();
    expect(observed?.aborted).toBe(false); // still one caller waiting

    b.abort();
    await settled;
    await tick(); // the abort is deferred by one macrotask
    expect(observed?.aborted).toBe(true);
  });

  it("is off by default", async () => {
    const { release, responder } = deferredResponse();
    const fetch = mockFetch(responder);
    const api = createClient({ baseURL: "https://api.test", fetch });

    const all = Promise.all([api.get("/users"), api.get("/users")]);
    release();
    await all;

    expect(fetch.calls).toHaveLength(2);
  });

  it("shares in-flight requests across extended clients", async () => {
    const { release, responder } = deferredResponse();
    const fetch = mockFetch(responder);
    const root = createClient({ baseURL: "https://api.test", fetch, dedup: true });
    const child = root.extend();

    const all = Promise.all([root.get("/users"), child.get("/users")]);
    release();
    await all;

    expect(fetch.calls).toHaveLength(1);
  });
});

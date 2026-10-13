import type { FetchLike } from "../src/types.js";

export interface RecordedCall {
  url: string;
  init: RequestInit;
}

export interface MockFetch {
  (input: string, init: RequestInit): Promise<Response>;
  calls: RecordedCall[];
}

type Responder = Response | Error | (() => Response | Error | Promise<Response>);

/**
 * Builds a `fetch` double that replays a queue of responses.
 *
 * The last entry repeats once the queue is exhausted, so tests only have to
 * describe the responses they actually care about.
 */
export function mockFetch(...responders: Responder[]): MockFetch {
  const calls: RecordedCall[] = [];
  let index = 0;

  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });

    const responder = responders[Math.min(index, responders.length - 1)];
    index += 1;

    // Behave like a real fetch: abort rejects the in-flight promise.
    const settle = (async () => {
      const value = typeof responder === "function" ? await responder() : responder;
      if (value instanceof Error) throw value;
      // A Response body can only be read once, and the queue may replay an
      // entry, so hand out a clone and keep the original pristine.
      if (!value) throw new Error("mockFetch: responder produced no response");
      return value.bodyUsed ? value : value.clone();
    })();

    const signal = init.signal;
    if (!signal) return await settle;
    if (signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");

    return await Promise.race([
      settle,
      new Promise<never>((_, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("The operation was aborted.", "AbortError")),
          { once: true },
        );
      }),
    ]);
  }) as MockFetch;

  fn.calls = calls;
  return fn satisfies FetchLike & { calls: RecordedCall[] };
}

/**
 * Layers a default content type under caller-supplied headers.
 *
 * `HeadersInit` may be a record, an array of pairs or a `Headers`; spreading
 * the latter two into an object would produce numeric keys, so they go through
 * `Headers` instead.
 */
function withContentType(contentType: string, headers: HeadersInit | undefined): Headers {
  const merged = new Headers({ "content-type": contentType });
  for (const [key, value] of new Headers(headers)) merged.set(key, value);
  return merged;
}

/** A JSON response with a sane content type. */
export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: withContentType("application/json", init.headers),
  });
}

/** A plain text response. */
export function textResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    ...init,
    headers: withContentType("text/plain", init.headers),
  });
}

/** Reads a recorded request body back as a string. */
export function bodyOf(call: RecordedCall): string {
  return typeof call.init.body === "string" ? call.init.body : "";
}

/** Reads a header from a recorded call. */
export function headerOf(call: RecordedCall, name: string): string | undefined {
  return (call.init.headers as Record<string, string> | undefined)?.[name.toLowerCase()];
}

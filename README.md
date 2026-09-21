# FetchFlow

**Production networking, built on Fetch.**

A TypeScript-first HTTP client that adds the things you always end up writing by
hand around `fetch()` — base URLs, JSON encoding, query strings, timeouts,
retries with backoff, interceptors and typed errors — without pulling in a
single runtime dependency.

```bash
npm install @fetchflow/core
```

```ts
import { createClient } from "@fetchflow/core";

const api = createClient({
  baseURL: "https://api.example.com",
  timeout: 10_000,
  retry: { attempts: 3 },
});

const { data } = await api.get<User>("/users/123");
```

---

## Table of contents

- [Why FetchFlow](#why-fetchflow)
- [Requirements](#requirements)
- [Creating a client](#creating-a-client)
- [Making requests](#making-requests)
- [The response object](#the-response-object)
- [Request bodies](#request-bodies)
- [Query parameters](#query-parameters)
- [Headers](#headers)
- [Error handling](#error-handling)
- [Timeouts and cancellation](#timeouts-and-cancellation)
- [Retries](#retries)
- [Interceptors](#interceptors)
- [Extending clients](#extending-clients)
- [Response types](#response-types)
- [Transforms](#transforms)
- [Testing](#testing)
- [Runtime support](#runtime-support)
- [API reference](#api-reference)
- [Design notes and limitations](#design-notes-and-limitations)

---

## Why FetchFlow

`fetch()` is the right primitive and the wrong ergonomic. Every codebase that
uses it directly grows the same wrapper: a base URL, `JSON.stringify` on the way
out, `res.json()` on the way back, an `if (!res.ok) throw` that loses the error
body, an `AbortController` for timeouts, and a retry loop someone wrote at 2am.

FetchFlow is that wrapper, written once and tested.

| | Raw `fetch` | FetchFlow |
| --- | --- | --- |
| Non-2xx | Resolves. You must check `res.ok` | Throws `HttpError` with the parsed error body |
| JSON | `JSON.stringify` / `res.json()` by hand | Automatic in both directions |
| Base URL | Manual string concatenation | `baseURL` |
| Query strings | Build `URLSearchParams` yourself | `params`, with array formats |
| Timeouts | Wire up an `AbortController` | `timeout: 5000` |
| Retries | Write the loop | `retry: { attempts: 3 }`, exponential backoff + jitter |
| Errors | `TypeError: fetch failed` for everything | Distinct typed errors with guards |
| Auth refresh | Scattered call sites | One response interceptor |

What it deliberately is **not**: a request/response mocking framework, a cache,
or a replacement for your data-fetching library. It is the transport layer.

---

## Requirements

A runtime with global `fetch`, `AbortController` and `Request`/`Response`:

- Node.js 18+
- Bun, Deno
- All modern browsers
- Cloudflare Workers and other edge runtimes
- React Native (0.71+)

On older runtimes, or when you want to route through a custom agent, pass your
own implementation — see [Testing](#testing).

---

## Creating a client

`createClient` takes the defaults every request from that client will inherit.

```ts
import { createClient } from "@fetchflow/core";

const api = createClient({
  baseURL: "https://api.example.com/v1",
  headers: {
    accept: "application/json",
    "x-client": "web",
  },
  timeout: 10_000,
  retry: { attempts: 3 },
});
```

Every option can be overridden per call:

```ts
await api.get("/slow-report", { timeout: 60_000 });
```

For a one-off request you do not want to build a client for, use the default
export-style singleton:

```ts
import { fetchFlow } from "@fetchflow/core";

const { data } = await fetchFlow.get<Health>("https://api.example.com/health");
```

Prefer `createClient` for anything beyond a couple of calls — shared defaults
and interceptors are the whole point.

---

## Making requests

Methods without a body take `(url, options)`:

```ts
await api.get<User>("/users/1");
await api.delete("/users/1");
await api.head("/users/1");
await api.options("/users");
```

Methods with a body take `(url, body, options)`:

```ts
await api.post<User>("/users", { name: "Ada" });
await api.put<User>("/users/1", { name: "Ada Lovelace" });
await api.patch<User>("/users/1", { name: "Ada L." });
```

`request` is the general form, and the only way to send a non-standard method:

```ts
await api.request<Report>("/reports", {
  method: "REPORT",
  body: { range: "30d" },
});
```

Relative paths resolve against `baseURL`. An absolute URL ignores it entirely,
so one client can still reach another origin:

```ts
await api.get("/users");                          // https://api.example.com/v1/users
await api.get("https://status.example.com/up");   // untouched
```

The type parameter flows through to `response.data`:

```ts
interface User {
  id: number;
  name: string;
}

const response = await api.get<User>("/users/1");
response.data.name; // string
```

> `<T>` is an assertion about what the server returns, not a validation of it.
> If you need a guarantee, parse in a `transformResponse` — see
> [Transforms](#transforms).

---

## The response object

Every successful call resolves to a `FetchFlowResponse<T>`:

```ts
const response = await api.get<User>("/users/1");

response.data;        // T — the parsed body
response.status;      // 200
response.statusText;  // "OK"
response.headers;     // Headers
response.url;         // final URL, after redirects
response.ok;          // whether the status passed validateStatus
response.raw;         // the underlying Response (body already consumed)
response.request;     // the resolved request: method, url, headers, attempt
```

`response.request.attempt` tells you how many tries it took, which is useful in
logs when retries are on.

---

## Request bodies

Plain objects and arrays are JSON-encoded and get a
`content-type: application/json` header automatically:

```ts
await api.post("/users", { name: "Ada" });
// body: '{"name":"Ada"}'
```

Anything `fetch` already understands is passed through untouched, so the runtime
can set the right content type itself — including the multipart boundary:

```ts
const form = new FormData();
form.set("avatar", file);
await api.post("/avatar", form); // no content-type forced

await api.post("/form", new URLSearchParams({ a: "1" }));
await api.post("/raw", new Uint8Array([1, 2, 3]));
await api.post("/text", "already serialized");
```

To send JSON with a different content type, set it explicitly:

```ts
await api.post("/events", { type: "click" }, {
  headers: { "content-type": "application/vnd.api+json" },
});
```

`GET` and `HEAD` never send a body, even if you pass one.

---

## Query parameters

```ts
await api.get("/users", { params: { page: 2, active: true } });
// /users?page=2&active=true
```

- `null` and `undefined` values are **omitted**, not sent as `"null"`.
- `Date` values are serialized as ISO strings.
- Client-level `params` merge with per-request ones; a per-request key replaces
  the inherited value rather than appending to it.
- A query string already in the path is preserved.

```ts
const api = createClient({
  baseURL: "https://api.example.com",
  params: { api_key: "abc" },
});

await api.get("/search?sort=asc", { params: { q: "ada", page: null } });
// /search?sort=asc&api_key=abc&q=ada
```

Arrays support four encodings via `arrayFormat` (default `"repeat"`):

```ts
await api.get("/posts", { params: { tag: ["a", "b"] }, arrayFormat: "repeat" });
// tag=a&tag=b
// "brackets" -> tag[]=a&tag[]=b
// "indices"  -> tag[0]=a&tag[1]=b
// "comma"    -> tag=a,b
```

---

## Headers

Headers merge across layers, and keys are case-insensitive:

```ts
const api = createClient({
  headers: { authorization: "Bearer root", "x-app": "web" },
});

await api.get("/x", { headers: { Authorization: "Bearer scoped" } });
// authorization: Bearer scoped
// x-app: web
```

Setting a header to `null` **removes** an inherited one — how a single request
opts out of a client-wide `Authorization`:

```ts
await api.get("/public", { headers: { authorization: null } });
```

---

## Error handling

FetchFlow throws on failure instead of handing you a response to inspect. A
non-2xx status is an error, and the parsed error body is on it:

```ts
import { isHttpError } from "@fetchflow/core";

try {
  await api.get<User>("/users/999");
} catch (error) {
  if (isHttpError<{ message: string }>(error)) {
    error.status;               // 404
    error.response.data.message // "User not found" — the server's error body
    error.response.headers;     // Headers
    error.request.url;          // the URL that failed
  }
}
```

### The error types

| Class | Code | Thrown when |
| --- | --- | --- |
| `HttpError` | `ERR_HTTP_STATUS` | A response arrived but its status failed `validateStatus` |
| `TimeoutError` | `ERR_TIMEOUT` | The request outlived its `timeout` |
| `NetworkError` | `ERR_NETWORK` | The request never reached the server (DNS, TLS, offline, CORS) |
| `CanceledError` | `ERR_CANCELED` | Your `AbortSignal` fired |
| `ParseError` | `ERR_PARSE` | The body could not be decoded as the requested type |
| `ConfigError` | `ERR_CONFIG` | The request was unusable before dispatch |

All six extend `FetchFlowError`, so one `catch` distinguishes "the request
failed" from "my code threw":

```ts
import { isFetchFlowError, ErrorCode } from "@fetchflow/core";

try {
  await api.get("/users");
} catch (error) {
  if (!isFetchFlowError(error)) throw error; // a real bug — let it surface

  switch (error.code) {
    case ErrorCode.HttpStatus: return showServerMessage(error);
    case ErrorCode.Timeout:
    case ErrorCode.Network:   return showRetryPrompt();
    case ErrorCode.Canceled:  return; // the user navigated away
    default:                  throw error;
  }
}
```

Guards are exported for each: `isHttpError`, `isTimeoutError`, `isNetworkError`,
`isCanceledError`, `isParseError`, `isFetchFlowError`.

Every error has a `toJSON()` producing a flat, log-friendly object:

```ts
logger.error(error.toJSON());
// { name: "HttpError", code: "ERR_HTTP_STATUS", status: 503,
//   method: "GET", url: "https://api.example.com/v1/users", attempt: 3 }
```

### Choosing what counts as success

```ts
// Treat 404 as a normal outcome rather than an exception.
const response = await api.get("/users/1", {
  validateStatus: (status) => status === 404 || (status >= 200 && status < 300),
});
if (response.status === 404) return null;
```

`validateStatus: null` disables status checking entirely — every response
resolves, and you inspect `response.status` yourself.

> Note: `304 Not Modified` is outside the default 2xx range. Conditional
> requests need to opt it in via `validateStatus`.

---

## Timeouts and cancellation

`timeout` is milliseconds, and `0` (the default) means no timeout:

```ts
const api = createClient({ baseURL: "...", timeout: 10_000 });

await api.get("/report", { timeout: 60_000 }); // this one may take longer
await api.get("/stream", { timeout: 0 });      // no limit
```

The timeout covers connection, response and body decoding. When it elapses the
underlying `fetch` is aborted and a `TimeoutError` is thrown.

Your own signal composes with it — whichever fires first wins, and each produces
its own error type:

```ts
const controller = new AbortController();

const pending = api.get("/search", {
  params: { q },
  signal: controller.signal,
  timeout: 5_000,
});

controller.abort(); // -> CanceledError (not TimeoutError)
```

Cancellation is honoured between retries too: aborting during a backoff sleep
stops the retry loop immediately rather than waiting it out.

---

## Retries

Retries are **off by default**. Turn them on with a count or a policy:

```ts
const api = createClient({ retry: 3 });                  // shorthand
const api = createClient({ retry: { attempts: 3 } });    // same thing
```

`attempts` is the number of retries *after* the first try, so `attempts: 3`
means up to 4 requests.

### What is retried by default

- **Methods:** `GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE` — the idempotent ones.
  `POST` and `PATCH` are excluded, because replaying them can create a second
  order. Opt in explicitly if your endpoint is safe.
- **Statuses:** `408`, `425`, `429`, `500`, `502`, `503`, `504`.
- **Transport failures:** any `NetworkError`.

`CanceledError` is never retried.

### Backoff

Exponential with full jitter, capped:

```ts
retry: {
  attempts: 4,
  delay: 300,          // base, ms
  backoffFactor: 2,    // 300 -> 600 -> 1200 -> 2400
  maxDelay: 30_000,    // cap for any single wait
  jitter: true,        // randomize within the window (default, keep it on)
}
```

Jitter is on by default because clients retrying on identical schedules is what
turns a brief blip into a thundering herd.

A `Retry-After` header — in seconds or as an HTTP date — overrides the computed
backoff. Set `respectRetryAfter: false` to ignore it.

### Full control

```ts
const api = createClient({
  retry: {
    attempts: 5,
    methods: ["GET", "POST"],           // this API's POSTs are idempotent
    statusCodes: [429, 503],
    shouldRetry: ({ response, error, attempt }) => {
      if (response?.status === 429) return true;   // always back off on rate limits
      if (response?.status === 503) return attempt < 3;
      return Boolean(error);                       // transport failures
    },
    onRetry: ({ attempt, delay, request, response }) => {
      logger.warn("retrying", {
        url: request.url,
        attempt,
        delay,
        status: response?.status,
      });
    },
  },
});
```

`shouldRetry` replaces the built-in decision entirely. `onRetry` runs before
each backoff — use it for logging and metrics.

---

## Interceptors

### Request interceptors

Run in **registration order**, before dispatch. Mutate and return the request:

```ts
api.interceptors.request.use((request) => {
  request.headers["authorization"] = `Bearer ${getToken()}`;
  request.headers["x-request-id"] = crypto.randomUUID();
  return request;
});
```

They can be async, which is how you await a token:

```ts
api.interceptors.request.use(async (request) => {
  request.headers["authorization"] = `Bearer ${await getFreshToken()}`;
  return request;
});
```

Throwing from one rejects the request before anything is sent.

> Request interceptors run **once per request**, not once per retry attempt.

### Response interceptors

Run in registration order on the way back. The second argument sees errors:

```ts
api.interceptors.response.use(
  (response) => {
    metrics.timing("http", { status: response.status, url: response.url });
    return response;
  },
  (error) => {
    metrics.increment("http.error");
    throw error; // rethrow, or return a response to recover
  },
);
```

Returning a response from the rejection handler **recovers** the request:

```ts
api.interceptors.response.use(undefined, (error) => {
  if (isHttpError(error) && error.status === 404) {
    return { ...error.response, data: null };
  }
  throw error;
});
```

### Token refresh

The canonical pattern, with a shared in-flight promise so a burst of 401s
triggers exactly one refresh:

```ts
let refreshing: Promise<string> | null = null;

api.interceptors.response.use(undefined, async (error) => {
  if (!isHttpError(error) || error.status !== 401) throw error;
  if (error.request?.meta.retried) throw error; // only try once

  refreshing ??= refreshToken().finally(() => {
    refreshing = null;
  });
  const token = await refreshing;

  return api.request(error.request!.url, {
    ...error.request!.options,
    headers: { ...error.request!.headers, authorization: `Bearer ${token}` },
    meta: { retried: true },
  });
});
```

`meta` is arbitrary data carried through the pipeline and never sent over the
wire — the right place for flags like this.

### Removing interceptors

```ts
const id = api.interceptors.request.use(addAuth);
api.interceptors.request.eject(id);
api.interceptors.request.clear(); // remove all
```

Ids stay stable after an ejection.

---

## Extending clients

`extend` creates a child that inherits defaults **and a copy of the current
interceptors**, with overrides layered on top:

```ts
const base = createClient({
  baseURL: "https://api.example.com",
  timeout: 10_000,
});
base.interceptors.request.use(addAuth);

const billing = base.extend({
  baseURL: "https://api.example.com/billing",
  retry: { attempts: 5 },
  headers: { "x-scope": "billing" },
});
```

Headers, `meta`, `fetchOptions` and object-form `retry` policies merge field by
field. Everything else is replaced.

Interceptors are **copied at the moment `extend()` is called** — a child never
mutates its parent, and interceptors added to the parent afterwards do not reach
existing children. Register shared interceptors on the base client first.

---

## Response types

By default (`responseType: "auto"`) the body is decoded from its `Content-Type`:

| Content-Type | Parsed as |
| --- | --- |
| `application/json`, `*+json` | `json` |
| `text/*`, `application/xml`, `application/x-www-form-urlencoded` | `text` |
| `multipart/form-data` | `FormData` |
| missing | `text` |
| anything else | `Blob` (or `ArrayBuffer` where `Blob` is unavailable) |

Bodiless responses — `204`, `205`, `304`, or `content-length: 0` — give
`data === undefined` rather than an empty string.

Force a reader when the server lies about its content type:

```ts
await api.get("/data", { responseType: "json" });
await api.get("/file", { responseType: "blob" });
await api.get("/file", { responseType: "arrayBuffer" });
await api.get("/page", { responseType: "text" });
```

`"stream"` hands back `response.data` as the raw `ReadableStream` without
consuming it:

```ts
const { data: stream } = await api.get<ReadableStream>("/download", {
  responseType: "stream",
  timeout: 0,
});

for await (const chunk of stream) {
  // ...
}
```

---

## Transforms

`transformRequest` runs after body encoding, before dispatch:

```ts
await api.post("/events", { type: "click" }, {
  transformRequest: (body) => compress(body as string),
});
```

`transformResponse` runs on the parsed body, before it becomes `response.data`.
This is where runtime validation belongs:

```ts
const response = await api.get("/users/1", {
  transformResponse: (data) => UserSchema.parse(data), // zod, valibot, ...
});
response.data; // validated, not just asserted
```

Unwrapping an envelope is the other common use:

```ts
const api = createClient({
  baseURL: "https://api.example.com",
  transformResponse: (data) => (data as { data: unknown }).data,
});
```

---

## Testing

Inject a `fetch` implementation instead of patching globals:

```ts
import { createClient } from "@fetchflow/core";

const api = createClient({
  baseURL: "https://api.example.com",
  fetch: async (url, init) => {
    expect(url).toBe("https://api.example.com/users/1");
    expect(init.method).toBe("GET");
    return new Response(JSON.stringify({ id: 1, name: "Ada" }), {
      headers: { "content-type": "application/json" },
    });
  },
});

const { data } = await api.get<User>("/users/1");
```

The same hook routes requests through a proxy agent, an instrumented `fetch`, or
a runtime-specific implementation:

```ts
import { fetch as undiciFetch, ProxyAgent } from "undici";

const dispatcher = new ProxyAgent("http://proxy.internal:8080");
const api = createClient({
  fetch: (url, init) => undiciFetch(url, { ...init, dispatcher }) as Promise<Response>,
});
```

When `fetch` is not supplied, the global is resolved **per request**, so a test
double installed on `globalThis` after the client is created still takes effect.

Set `retry.delay: 0` and `jitter: false` in tests to keep retry cases fast and
deterministic.

---

## Runtime support

Zero runtime dependencies, no Node built-ins, published as ESM and CJS with
`sideEffects: false` so bundlers can tree-shake unused exports.

Cloudflare Workers and similar runtimes accept non-standard `fetch` options via
`fetchOptions`:

```ts
await api.get("/cached", {
  fetchOptions: { cf: { cacheTtl: 300, cacheEverything: true } },
});
```

---

## API reference

Detailed references live in [`docs/`](docs/):

- [`docs/api.md`](docs/api.md) — every option, method and type
- [`docs/recipes.md`](docs/recipes.md) — auth, pagination, uploads, concurrency, edge
- [`docs/SPEC.md`](docs/SPEC.md) — the original product specification

### Exports at a glance

```ts
import {
  // client
  createClient,
  fetchFlow,

  // errors
  FetchFlowError, HttpError, TimeoutError,
  NetworkError, CanceledError, ParseError, ConfigError,
  ErrorCode,
  isFetchFlowError, isHttpError, isTimeoutError,
  isNetworkError, isCanceledError, isParseError,

  // building blocks, for custom pipelines
  InterceptorRegistry,
  buildURL, joinURL, isAbsoluteURL, toSearchParams,
  mergeHeaders, normalizeHeaders,
  mergeOptions, defaultValidateStatus,
  computeBackoff, parseRetryAfter,
  DEFAULT_RETRY_METHODS, DEFAULT_RETRY_STATUS_CODES,
} from "@fetchflow/core";

import type {
  ClientOptions, RequestOptions, FetchFlowClient, FetchFlowResponse,
  ResolvedRequest, RetryOptions, RetryContext,
  ResponseType, ArrayFormat, HttpMethod, QueryParams,
  FetchLike, Interceptor, InterceptorManager,
} from "@fetchflow/core";
```

---

## Design notes and limitations

Things worth knowing before you adopt it:

- **Request interceptors run once per request, not per retry attempt.** A token
  that expires mid-retry will not be refreshed by a request interceptor; handle
  that in a response interceptor.
- **Stream request bodies are never retried.** A `ReadableStream` is consumed by
  the first attempt and cannot be replayed, so retry is skipped for it.
- **Retry order vs. interceptors.** Retries happen *inside* dispatch, below the
  interceptor chain. Response interceptors see only the final outcome.
- **No upload or download progress.** The Fetch standard does not expose upload
  progress; for downloads, use `responseType: "stream"` and count bytes.
- **No built-in cache or deduplication.** That belongs a layer up, in your data
  layer.
- **`<T>` is an assertion, not validation.** Use `transformResponse` with a
  schema library when the payload is untrusted.

---

## Development

```bash
npm install
npm run typecheck     # tsc --noEmit
npm test              # vitest
npm run test:coverage
npm run build         # tsdown -> dist/ (ESM + CJS + .d.ts)
```

## License

MIT

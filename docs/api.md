# API reference

Complete reference for `celero`. For a guided introduction, start with
the [README](../README.md).

- [`createClient(options)`](#createclientoptions)
- [`celero`](#celero)
- [Client methods](#client-methods)
- [`ClientOptions` / `RequestOptions`](#clientoptions--requestoptions)
- [`RetryOptions`](#retryoptions)
- [`CacheOptions`](#cacheoptions)
- [`BreakerOptions`](#breakeroptions)
- [`DedupOptions`](#dedupoptions)
- [Schema validation](#schema-validation)
- [Streaming](#streaming)
- [`RetryContext`](#retrycontext)
- [`CeleroResponse<T>`](#celeroresponset)
- [`ResolvedRequest`](#resolvedrequest)
- [Interceptors](#interceptors)
- [Errors](#errors)
- [Utilities](#utilities)
- [Option resolution order](#option-resolution-order)

---

## `createClient(options)`

```ts
function createClient(options?: ClientOptions): CeleroClient;
```

Creates a client whose options become the defaults for every request it makes.
Any option can be overridden per call.

```ts
const api = createClient({ baseURL: "https://api.example.com", timeout: 10_000 });
```

## `celero`

```ts
const celero: CeleroClient;
```

A ready-made client with no defaults, for one-off calls. Prefer `createClient`
for anything more — shared defaults and interceptors are the point.

---

## Client methods

| Method | Signature |
| --- | --- |
| `request` | `(url: string, options?: RequestOptions<T>) => Promise<CeleroResponse<T>>` |
| `get` | `(url, options?) => Promise<CeleroResponse<T>>` |
| `delete` | `(url, options?) => Promise<CeleroResponse<T>>` |
| `head` | `(url, options?) => Promise<CeleroResponse<T>>` |
| `options` | `(url, options?) => Promise<CeleroResponse<T>>` |
| `post` | `(url, body?, options?) => Promise<CeleroResponse<T>>` |
| `put` | `(url, body?, options?) => Promise<CeleroResponse<T>>` |
| `patch` | `(url, body?, options?) => Promise<CeleroResponse<T>>` |
| `extend` | `(options?: ClientOptions) => CeleroClient` |

Plus two properties:

| Property | Type |
| --- | --- |
| `defaults` | `ClientOptions` — the normalized options this client was created with |
| `interceptors` | `{ request: InterceptorManager<ResolvedRequest>; response: InterceptorManager<CeleroResponse> }` |

`request` is the only way to send a method without a helper:

```ts
await api.request("/reports", { method: "REPORT", body: { range: "30d" } });
```

### `extend(options)`

Returns a child client with `options` layered over the parent's defaults and a
**copy** of the parent's current interceptors. The child never mutates the
parent, and interceptors registered on the parent after `extend()` do not reach
existing children.

---

## `ClientOptions` / `RequestOptions`

`ClientOptions` is `RequestOptions` plus `fetch`. Everything is optional.

### Request shape

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `method` | `HttpMethod \| string` | `"GET"` | Uppercased before dispatch |
| `baseURL` | `string` | — | Ignored when the path is absolute or protocol-relative |
| `headers` | `Record<string, string \| number \| boolean \| null> \| [string, string][] \| Headers` | — | Keys are case-insensitive; `null` deletes an inherited header |
| `params` | `QueryObject \| URLSearchParams \| string` | — | Nullish values omitted, `Date` becomes ISO, nested objects use bracket notation |
| `pathParams` | `Record<string, string \| number \| boolean>` | — | Fills `:name` placeholders; values are percent-encoded |
| `arrayFormat` | `"repeat" \| "brackets" \| "comma" \| "indices"` | `"repeat"` | How array params are encoded |
| `body` | `unknown` | — | Plain objects/arrays are JSON-encoded; native types pass through |

### Response handling

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `responseType` | `"auto" \| "json" \| "text" \| "blob" \| "arrayBuffer" \| "formData" \| "stream" \| "sse" \| "ndjson"` | `"auto"` | `"auto"` decodes from `Content-Type`; `"sse"`/`"ndjson"` yield async iterables |
| `validateStatus` | `((status: number) => boolean) \| null` | `status >= 200 && status < 300` | `null` accepts every status |
| `transformRequest` | `(body: BodyInit \| undefined, request: ResolvedRequest) => BodyInit \| undefined` | — | Runs after encoding, before dispatch |
| `transformResponse` | `(data: unknown, response: Response) => T \| Promise<T>` | — | Runs on the parsed body; the place for schema validation |

### Reliability

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `timeout` | `number` | `0` | Milliseconds; `0` disables. Covers dispatch through body decode |
| `signal` | `AbortSignal \| null` | — | Composed with the timeout; whichever fires first wins |
| `retry` | `RetryOptions \| number \| false` | `false` | A number is shorthand for `{ attempts: n }` |
| `responseCache` | `CacheOptions \| number \| false` | `false` | A number is shorthand for `{ ttl: n }` |
| `dedup` | `DedupOptions \| boolean` | `false` | Coalesce identical in-flight requests |
| `breaker` | `BreakerOptions \| boolean` | `false` | Fail fast while an origin is unhealthy |
| `schema` | `StandardSchemaV1` | — | Validates `response.data`; also infers its type |
| `onUploadProgress` | `(progress: Progress) => void` | — | Sends the body as a stream so bytes can be counted |
| `onDownloadProgress` | `(progress: Progress) => void` | — | Supported on every runtime |

### Escape hatches

| Option | Type | Notes |
| --- | --- | --- |
| `meta` | `Record<string, unknown>` | Carried through the pipeline; never sent over the wire |
| `fetch` | `(input: string, init: RequestInit) => Promise<Response>` | Client-level only. Resolved per request when omitted |
| `fetchOptions` | `Record<string, unknown>` | Spread into the `RequestInit` — for runtime extensions like Cloudflare's `cf` |
| `credentials`, `mode`, `cache`, `redirect`, `referrer`, `referrerPolicy`, `integrity`, `keepalive`, `duplex` | standard `fetch` types | Forwarded verbatim. `duplex` defaults to `"half"` for stream bodies |

---

## `RetryOptions`

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `attempts` | `number` | `0` | Retries **after** the first try. `attempts: 3` means up to 4 requests |
| `methods` | `string[]` | `["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]` | Idempotent methods only, by default |
| `statusCodes` | `number[]` | `[408, 425, 429, 500, 502, 503, 504]` | |
| `delay` | `number` | `300` | Base backoff, ms |
| `backoffFactor` | `number` | `2` | Multiplier per attempt |
| `maxDelay` | `number` | `30_000` | Cap for any single wait |
| `jitter` | `boolean` | `true` | Full jitter. Keep it on |
| `respectRetryAfter` | `boolean` | `true` | Honour `Retry-After` (seconds or HTTP date) |
| `shouldRetry` | `(ctx: RetryContext) => boolean \| Promise<boolean>` | — | Replaces the built-in decision entirely |
| `onRetry` | `(ctx: RetryContext) => void \| Promise<void>` | — | Runs before each backoff |

Backoff for attempt *n*, when no `Retry-After` applies:

```
base = min(delay * backoffFactor^(n-1), maxDelay)
wait = jitter ? random(0, base) : base
```

`CanceledError` is never retried. Stream request bodies are never retried,
because they cannot be replayed.

## `RetryContext`

```ts
interface RetryContext {
  attempt: number;           // the attempt that just failed, from 1
  maxAttempts: number;       // total allowed, including the first
  request: ResolvedRequest;
  error?: unknown;           // set when the failure was not a bad status
  response?: Response;       // set when the failure was a bad status
  delay: number;             // ms we intend to wait before retrying
}
```

---

## `CacheOptions`

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `ttl` | `number` | `0` | How long an entry stays fresh, in ms |
| `staleWhileRevalidate` | `number` | `0` | Window after `ttl` where stale is served while refreshing |
| `methods` | `string[]` | `["GET", "HEAD"]` | Safe methods only, by default |
| `store` | `CacheStore` | in-memory LRU (500) | Sync or async; `localStorage`/IndexedDB both work |
| `respectCacheControl` | `boolean` | `true` | Response `Cache-Control` overrides `ttl`; honours `no-store`/`no-cache` |
| `revalidate` | `boolean` | `true` | Send `If-None-Match`/`If-Modified-Since` for an expired entry with a validator |
| `vary` | `string[]` | `["accept", "accept-language", "authorization"]` | Headers that form part of the key |
| `key` | `(request) => string` | — | Replaces key generation entirely |

Only successful responses are stored. An entry is skipped when it would be
neither fresh nor revalidatable.

### `CacheEntry`

```ts
interface CacheEntry<T = unknown> {
  data: T;
  status: number;
  statusText: string;
  headers: Array<[string, string]>;  // entries, so it stays serializable
  url: string;
  storedAt: number;                  // epoch ms
  staleAt: number;                   // fresh before this
  expiresAt: number;                 // unusable after this, except to revalidate
  etag?: string;
  lastModified?: string;
}
```

### `CacheStore`

```ts
interface CacheStore {
  get(key: string): CacheEntry | undefined | Promise<CacheEntry | undefined>;
  set(key: string, entry: CacheEntry): void | Promise<void>;
  delete(key: string): void | Promise<void>;
  clear(): void | Promise<void>;
  keys?(): string[] | Promise<string[]>;  // needed for invalidate()
}
```

A store without `keys()` cannot support `cache.invalidate()`; calling it throws
`ConfigError`. `cache.clear()` always works.

`client.cache` operates on the **client-level** store — the one given to
`createClient`, or the default in-memory LRU. A `store` supplied per request is
used for that request but is not reachable from `client.cache`.

### `client.cache`

```ts
await api.cache.invalidate("/users/1");
await api.cache.invalidate({ url: "/users/1", method: "GET" });
await api.cache.invalidate((key) => key.includes("/users/"));
await api.cache.clear();
```

---

## `BreakerOptions`

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `failureThreshold` | `number` | `5` | Consecutive failures before opening |
| `resetTimeout` | `number` | `30_000` | How long the circuit stays open, in ms |
| `successThreshold` | `number` | `1` | Successful probes needed to close |
| `key` | `(request) => string` | origin | Groups requests into circuits |
| `isFailure` | `(error) => boolean` | 5xx, timeouts, transport | `4xx` does not count |
| `onStateChange` | `(state, key) => void` | — | State transition hook |

States are `"closed"`, `"open"` and `"half-open"`. A failed probe re-opens
immediately rather than counting to the threshold again.

Breaker options are read from the **client** when it is created; per-request
`breaker: false` opts a call out, but per-request tuning of thresholds does not
apply, because the circuit is shared state.

### `client.breaker`

```ts
api.breaker.stateOf("https://api.example.com"); // CircuitState
api.breaker.reset();
```

---

## `DedupOptions`

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `methods` | `string[]` | `["GET", "HEAD"]` | Safe methods only |
| `vary` | `string[]` | `["accept", "accept-language", "authorization"]` | Headers forming the key |
| `key` | `(request) => string` | — | Replaces key generation |

Joiners are reference-counted: one caller aborting rejects only that caller,
and the shared request is cancelled only when every caller has abandoned it.

---

## Schema validation

`schema` accepts any [Standard Schema](https://standardschema.dev)
implementation — Zod 3.24+, Valibot, ArkType — and both validates the body and
infers the response type.

```ts
const { data } = await api.get("/users/1", { schema: User });
//      ^? inferred from User, no type argument needed
```

- Runs **after** `transformResponse`.
- A failure throws `ParseError` listing up to five issues with their paths.
- For `ndjson`, each item is validated as it is yielded.
- Not applied to `stream` / `sse` responses.

The `StandardSchemaV1` interface is declared structurally, so Celero has no
dependency — type or runtime — on any schema library.

---

## Progress

```ts
interface Progress {
  loaded: number;   // bytes transferred so far
  total?: number;   // only when knowable without buffering
  ratio?: number;   // 0–1, present only with total
  rate: number;     // bytes/second, 0 until measurable
  done: boolean;    // true on the final report
}
```

`total` is known for strings, `ArrayBuffer`, typed arrays, `Blob`/`File` and
`URLSearchParams`. It is **not** known for `FormData` (the multipart encoding
with its boundary would have to be buffered to measure) or for a
`ReadableStream` body.

### Upload support

Implemented by sending the body as a `ReadableStream` and counting bytes as the
transport pulls them — the Fetch standard has no upload progress event.

| Runtime | Supported |
| --- | --- |
| Node 18+, Deno, Bun, Cloudflare Workers | yes |
| Chrome / Edge 105+ | HTTP/2 and HTTP/3 only |
| Safari, Firefox | no |

Two behaviours follow from streaming the body:

- `Content-Length` is restored when the size is known, so the request does not
  silently fall back to chunked encoding. Browsers forbid setting this header.
- The body is rebuilt for every retry attempt, so `retry` keeps working.

Download progress has no such caveats and works on every runtime.

Related exports: `sizeOf`, `countStream`, `withDownloadProgress`.

---

## Streaming

### `client.sse(url, options?)`

Resolves to a `StreamResponse<ServerSentEvent>`:

```ts
interface ServerSentEvent {
  event: string;   // "message" when the server omits it
  data: string;    // multiple data: lines joined with newlines
  id?: string;
  retry?: number;  // ms
}
```

### `client.ndjson(url, options?)`

Resolves to a `StreamResponse<T>`, one item per non-blank line. Pass `schema`
to validate and type each item.

### `StreamResponse<T>`

Identical to `CeleroResponse` except `data` is an `AsyncIterable<T>` and the
body has not been read.

```ts
interface StreamResponse<T> extends Omit<CeleroResponse<never>, "data"> {
  data: AsyncIterable<T>;
}
```

Streams are never cached, deduplicated or retried. `timeout` covers connecting
and reading headers, not the lifetime of the stream.

---

## `CeleroResponse<T>`

```ts
interface CeleroResponse<T = unknown> {
  data: T;                   // the parsed body
  status: number;
  statusText: string;
  headers: Headers;
  url: string;               // final URL, after redirects
  ok: boolean;               // whether the status passed validateStatus
  cached: boolean;           // true when served from the response cache
  raw: Response;             // body already consumed, unless responseType is "stream"
  request: ResolvedRequest;
}
```

## `ResolvedRequest`

What request interceptors receive, and what is attached to every response and
error.

```ts
interface ResolvedRequest {
  method: string;                       // uppercased
  url: string;                          // absolute, including query string
  headers: Record<string, string>;      // lowercased keys
  body: unknown;                        // as supplied, before encoding
  options: RequestOptions;              // merged with client defaults
  meta: Record<string, unknown>;
  attempt: number;                      // 1 on first dispatch, incremented per retry
}
```

Mutating `headers` in a request interceptor is the supported way to add auth,
tracing or idempotency keys.

---

## Interceptors

```ts
interface InterceptorManager<V> {
  use(
    onFulfilled?: (value: V) => V | Promise<V>,
    onRejected?: (error: unknown) => unknown,
  ): number;
  eject(id: number): void;
  clear(): void;
}
```

- Handlers run in **registration order** on both stages.
- Request handlers run **once per request**, not per retry attempt.
- Throwing from a request handler rejects before anything is sent.
- Returning a response from a response `onRejected` handler **recovers** the
  request; rethrowing propagates the error.
- `eject` leaves other ids stable.

`InterceptorRegistry` is exported if you want to build the same stage machinery
into your own pipeline.

---

## Errors

All errors extend `CeleroError`:

```ts
class CeleroError extends Error {
  readonly code: ErrorCode;
  readonly request: ResolvedRequest | undefined;
  toJSON(): Record<string, unknown>;
}
```

| Class | `code` | Extra properties |
| --- | --- | --- |
| `HttpError<T>` | `ERR_HTTP_STATUS` | `status: number`, `response: CeleroResponse<T>` |
| `TimeoutError` | `ERR_TIMEOUT` | `timeout: number` |
| `NetworkError` | `ERR_NETWORK` | `cause` — the original transport error |
| `CanceledError` | `ERR_CANCELED` | `cause` — the abort reason |
| `ParseError` | `ERR_PARSE` | `response: Response`, `cause` |
| `ConfigError` | `ERR_CONFIG` | — |
| `CircuitOpenError` | `ERR_CIRCUIT_OPEN` | `circuitKey: string`, `retryAfter: number` |

`ErrorCode` is exported as a const object and a type:

```ts
ErrorCode.HttpStatus; // "ERR_HTTP_STATUS"
ErrorCode.Timeout;    // "ERR_TIMEOUT"
ErrorCode.Network;    // "ERR_NETWORK"
ErrorCode.Canceled;   // "ERR_CANCELED"
ErrorCode.Parse;      // "ERR_PARSE"
ErrorCode.Config;     // "ERR_CONFIG"
```

Guards: `isCeleroError`, `isHttpError<T>`, `isTimeoutError`,
`isNetworkError`, `isCanceledError`, `isParseError`.

Prefer `code` over `instanceof` when errors may cross a bundle boundary, and
prefer the guards over both when you want narrowing.

---

## Utilities

Exported because they are useful on their own, and tree-shaken when unused.

| Function | Signature |
| --- | --- |
| `buildURL` | `(baseURL, path, clientParams, requestParams, arrayFormat?) => string` |
| `joinURL` | `(baseURL: string \| undefined, path: string) => string` |
| `isAbsoluteURL` | `(url: string) => boolean` |
| `toSearchParams` | `(params, arrayFormat?) => URLSearchParams` |
| `mergeHeaders` | `(...layers) => Record<string, string>` |
| `normalizeHeaders` | `(input) => Record<string, string \| undefined>` |
| `mergeOptions` | `(defaults, overrides?) => ClientOptions` |
| `defaultValidateStatus` | `(status: number) => boolean` |
| `computeBackoff` | `(attempt, options, retryAfter?) => number` |
| `parseRetryAfter` | `(header: string \| null, now?: number) => number \| undefined` |
| `DEFAULT_RETRY_METHODS` | `readonly string[]` |
| `DEFAULT_RETRY_STATUS_CODES` | `readonly number[]` |
| `TIMEOUT_REASON` | `symbol` — the abort reason Celero attaches to its own timeouts, so `signal.reason === TIMEOUT_REASON` distinguishes one from a caller's abort |

---

## Option resolution order

1. Client defaults from `createClient`.
2. Parent defaults, then child overrides, for each `extend()` in the chain.
3. Per-request options.

Merge rules:

| Option | Rule |
| --- | --- |
| `headers` | Merged key by key; `null` deletes |
| `meta` | Merged key by key |
| `fetchOptions` | Merged key by key |
| `params` | Merged; a per-request key replaces the inherited value |
| `retry`, `responseCache`, `dedup`, `breaker` | Merged field by field when both sides are objects; otherwise replaced |
| everything else | Replaced |

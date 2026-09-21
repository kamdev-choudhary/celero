# API reference

Complete reference for `@fetchflow/core`. For a guided introduction, start with
the [README](../README.md).

- [`createClient(options)`](#createclientoptions)
- [`fetchFlow`](#fetchflow)
- [Client methods](#client-methods)
- [`ClientOptions` / `RequestOptions`](#clientoptions--requestoptions)
- [`RetryOptions`](#retryoptions)
- [`RetryContext`](#retrycontext)
- [`FetchFlowResponse<T>`](#fetchflowresponset)
- [`ResolvedRequest`](#resolvedrequest)
- [Interceptors](#interceptors)
- [Errors](#errors)
- [Utilities](#utilities)
- [Option resolution order](#option-resolution-order)

---

## `createClient(options)`

```ts
function createClient(options?: ClientOptions): FetchFlowClient;
```

Creates a client whose options become the defaults for every request it makes.
Any option can be overridden per call.

```ts
const api = createClient({ baseURL: "https://api.example.com", timeout: 10_000 });
```

## `fetchFlow`

```ts
const fetchFlow: FetchFlowClient;
```

A ready-made client with no defaults, for one-off calls. Prefer `createClient`
for anything more — shared defaults and interceptors are the point.

---

## Client methods

| Method | Signature |
| --- | --- |
| `request` | `(url: string, options?: RequestOptions<T>) => Promise<FetchFlowResponse<T>>` |
| `get` | `(url, options?) => Promise<FetchFlowResponse<T>>` |
| `delete` | `(url, options?) => Promise<FetchFlowResponse<T>>` |
| `head` | `(url, options?) => Promise<FetchFlowResponse<T>>` |
| `options` | `(url, options?) => Promise<FetchFlowResponse<T>>` |
| `post` | `(url, body?, options?) => Promise<FetchFlowResponse<T>>` |
| `put` | `(url, body?, options?) => Promise<FetchFlowResponse<T>>` |
| `patch` | `(url, body?, options?) => Promise<FetchFlowResponse<T>>` |
| `extend` | `(options?: ClientOptions) => FetchFlowClient` |

Plus two properties:

| Property | Type |
| --- | --- |
| `defaults` | `ClientOptions` — the normalized options this client was created with |
| `interceptors` | `{ request: InterceptorManager<ResolvedRequest>; response: InterceptorManager<FetchFlowResponse> }` |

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
| `params` | `Record<string, QueryValue> \| URLSearchParams \| string` | — | `null`/`undefined` values are omitted; `Date` becomes ISO |
| `arrayFormat` | `"repeat" \| "brackets" \| "comma" \| "indices"` | `"repeat"` | How array params are encoded |
| `body` | `unknown` | — | Plain objects/arrays are JSON-encoded; native types pass through |

### Response handling

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `responseType` | `"auto" \| "json" \| "text" \| "blob" \| "arrayBuffer" \| "formData" \| "stream"` | `"auto"` | `"auto"` decodes from `Content-Type` |
| `validateStatus` | `((status: number) => boolean) \| null` | `status >= 200 && status < 300` | `null` accepts every status |
| `transformRequest` | `(body: BodyInit \| undefined, request: ResolvedRequest) => BodyInit \| undefined` | — | Runs after encoding, before dispatch |
| `transformResponse` | `(data: unknown, response: Response) => T \| Promise<T>` | — | Runs on the parsed body; the place for schema validation |

### Reliability

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `timeout` | `number` | `0` | Milliseconds; `0` disables. Covers dispatch through body decode |
| `signal` | `AbortSignal \| null` | — | Composed with the timeout; whichever fires first wins |
| `retry` | `RetryOptions \| number \| false` | `false` | A number is shorthand for `{ attempts: n }` |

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

## `FetchFlowResponse<T>`

```ts
interface FetchFlowResponse<T = unknown> {
  data: T;                   // the parsed body
  status: number;
  statusText: string;
  headers: Headers;
  url: string;               // final URL, after redirects
  ok: boolean;               // whether the status passed validateStatus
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

All errors extend `FetchFlowError`:

```ts
class FetchFlowError extends Error {
  readonly code: ErrorCode;
  readonly request: ResolvedRequest | undefined;
  toJSON(): Record<string, unknown>;
}
```

| Class | `code` | Extra properties |
| --- | --- | --- |
| `HttpError<T>` | `ERR_HTTP_STATUS` | `status: number`, `response: FetchFlowResponse<T>` |
| `TimeoutError` | `ERR_TIMEOUT` | `timeout: number` |
| `NetworkError` | `ERR_NETWORK` | `cause` — the original transport error |
| `CanceledError` | `ERR_CANCELED` | `cause` — the abort reason |
| `ParseError` | `ERR_PARSE` | `response: Response`, `cause` |
| `ConfigError` | `ERR_CONFIG` | — |

`ErrorCode` is exported as a const object and a type:

```ts
ErrorCode.HttpStatus; // "ERR_HTTP_STATUS"
ErrorCode.Timeout;    // "ERR_TIMEOUT"
ErrorCode.Network;    // "ERR_NETWORK"
ErrorCode.Canceled;   // "ERR_CANCELED"
ErrorCode.Parse;      // "ERR_PARSE"
ErrorCode.Config;     // "ERR_CONFIG"
```

Guards: `isFetchFlowError`, `isHttpError<T>`, `isTimeoutError`,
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
| `retry` | Merged field by field when both sides are objects; otherwise replaced |
| everything else | Replaced |

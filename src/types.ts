/**
 * Public type surface for Celero.
 *
 * Everything here is structural and runtime-agnostic: no Node, DOM-only or
 * bundler-specific types leak into the API.
 */

/** HTTP methods that carry first-class helpers on the client. */
export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS";

/**
 * How the response body should be read.
 *
 * `"auto"` (the default) picks a reader from the `Content-Type` header and
 * yields `undefined` for bodiless responses such as `204 No Content`.
 */
export type ResponseType =
  | "auto"
  | "json"
  | "text"
  | "blob"
  | "arrayBuffer"
  | "formData"
  | "stream"
  | "sse"
  | "ndjson";

/** Strategy used to encode array values in a query string. */
export type ArrayFormat = "repeat" | "brackets" | "comma" | "indices";

/** A scalar that can appear in a query string. */
export type QueryScalar = string | number | boolean | Date | null | undefined;

/**
 * A value that can appear in a query string.
 *
 * Nested objects and arrays are encoded with bracket notation, which is what
 * JSON:API and Rails-style backends expect.
 */
export type QueryValue =
  | QueryScalar
  | ReadonlyArray<QueryValue>
  | { readonly [key: string]: QueryValue };

/** A nested group of query values. */
export type QueryObject = { readonly [key: string]: QueryValue };

/** Query parameters accepted by {@link RequestOptions.params}. */
export type QueryParams = QueryObject | URLSearchParams | string;

/** Header bag accepted anywhere headers can be supplied. */
export type HeadersInit_ =
  | Record<string, string | number | boolean | null | undefined>
  | [string, string][]
  | Headers;

/**
 * The `fetch` implementation used to dispatch requests.
 *
 * Structurally compatible with the global `fetch`, `node-fetch`, `undici` and
 * the usual test doubles.
 */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Per-request options.
 *
 * Every field may also be set on the client, where it becomes the default for
 * all requests. See {@link ClientOptions}.
 */
export interface RequestOptions<T = unknown> {
  /** HTTP method. Defaults to `"GET"`. */
  method?: HttpMethod | (string & {});

  /** Base URL applied to relative paths. Absolute URLs bypass it. */
  baseURL?: string;

  /** Request headers. A header set to `null`/`undefined` removes an inherited one. */
  headers?: HeadersInit_;

  /** Query parameters appended to the URL. Merged with client-level params. */
  params?: QueryParams;

  /**
   * Values for `:name` placeholders in the path.
   *
   * Percent-encoded on substitution, so an id cannot break out of its segment.
   */
  pathParams?: Record<string, string | number | boolean>;

  /** How array values are serialized into the query string. Defaults to `"repeat"`. */
  arrayFormat?: ArrayFormat;

  /**
   * Request body. Plain objects and arrays are JSON-encoded; `FormData`,
   * `URLSearchParams`, `Blob`, `ArrayBuffer`, typed arrays, streams and strings
   * are passed to `fetch` untouched.
   */
  body?: unknown;

  /** How to read the response body. Defaults to `"auto"`. */
  responseType?: ResponseType;

  /** Milliseconds before the request is aborted. `0` disables the timeout. Defaults to `0`. */
  timeout?: number;

  /** Caller-supplied abort signal. Composed with the timeout signal. */
  signal?: AbortSignal | null;

  /** Retry policy. `false` or `0` attempts disables retries. */
  retry?: RetryOptions | number | false;

  /**
   * Response cache policy. A number is shorthand for `{ ttl: n }`.
   * `false` (the default) disables caching.
   */
  responseCache?: CacheOptions | number | false;

  /**
   * Coalesce identical in-flight requests into one. `true` enables it with
   * defaults. Disabled by default.
   */
  dedup?: DedupOptions | boolean;

  /**
   * Circuit breaker policy. `true` enables it with defaults.
   * Disabled by default.
   */
  breaker?: BreakerOptions | boolean;

  /**
   * Validates `response.data` against a Standard Schema (Zod, Valibot,
   * ArkType). A failure throws {@link ParseError}.
   */
  schema?: StandardSchemaV1<unknown, T>;

  /**
   * Reports upload progress.
   *
   * Setting this sends the body as a stream so the bytes can be counted, which
   * changes the transfer encoding. See the README for runtime support.
   */
  onUploadProgress?: (progress: Progress) => void;

  /** Reports download progress. Supported on every runtime. */
  onDownloadProgress?: (progress: Progress) => void;

  /**
   * Decides which status codes resolve instead of throwing.
   * Defaults to `status >= 200 && status < 300`.
   */
  validateStatus?: ((status: number) => boolean) | null;

  /** Transforms the body after serialization but before dispatch. */
  transformRequest?: (
    body: BodyInit | undefined,
    request: ResolvedRequest,
  ) => BodyInit | undefined;

  /** Transforms the parsed body before it is handed back as `response.data`. */
  transformResponse?: (data: unknown, response: Response) => T | Promise<T>;

  /** Arbitrary data carried through interceptors. Never sent over the wire. */
  meta?: Record<string, unknown>;

  /** Standard `fetch` knobs forwarded verbatim to the `Request` constructor. */
  credentials?: RequestCredentials;
  mode?: RequestMode;
  cache?: RequestCache;
  redirect?: RequestRedirect;
  referrer?: string;
  referrerPolicy?: ReferrerPolicy;
  integrity?: string;
  keepalive?: boolean;
  duplex?: "half";

  /** Runtime-specific `fetch` extensions (for example Cloudflare's `cf` object). */
  fetchOptions?: Record<string, unknown>;
}

/** Options accepted by {@link createClient}. */
export interface ClientOptions<T = unknown> extends RequestOptions<T> {
  /** `fetch` implementation to use. Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
}

/**
 * A fully merged, normalized request.
 *
 * This is what request interceptors receive and mutate, and what is attached to
 * every response and error for debugging.
 */
export interface ResolvedRequest {
  /** Uppercased HTTP method. */
  method: string;
  /** Absolute URL including the serialized query string. */
  url: string;
  /** Normalized headers with lowercased keys. */
  headers: Record<string, string>;
  /** The body as supplied by the caller, before serialization. */
  body: unknown;
  /** Options this request was resolved from, with client defaults applied. */
  options: RequestOptions;
  /** Arbitrary caller data, carried through the pipeline. */
  meta: Record<string, unknown>;
  /** 1 for the first dispatch, incremented on every retry. */
  attempt: number;
}

/** The result of a successful request. */
export interface CeleroResponse<T = unknown> {
  /** The parsed response body. */
  data: T;
  /** HTTP status code. */
  status: number;
  /** HTTP status text. */
  statusText: string;
  /** Response headers. */
  headers: Headers;
  /** Final URL after redirects. */
  url: string;
  /** Whether the status passed `validateStatus`. */
  ok: boolean;

  /**
   * True when this response was served from the cache rather than the network.
   * On a cache hit `raw` is a synthetic `Response` with no body.
   */
  cached: boolean;
  /** The underlying `Response`. Its body is already consumed unless `responseType` is `"stream"`. */
  raw: Response;
  /** The request that produced this response. */
  request: ResolvedRequest;
}

/** Context passed to {@link RetryOptions.shouldRetry} and {@link RetryOptions.onRetry}. */
export interface RetryContext {
  /** The attempt that just failed, starting at 1. */
  attempt: number;
  /** Total attempts allowed, including the first. */
  maxAttempts: number;
  /** The request that failed. */
  request: ResolvedRequest;
  /** The error raised, if the failure was not a bad status. */
  error?: unknown;
  /** The response received, if the failure was a bad status. */
  response?: Response;
  /** Milliseconds this library intends to wait before retrying. */
  delay: number;
}

/** Retry policy. */
export interface RetryOptions {
  /** Number of retries after the initial attempt. Defaults to `0`. */
  attempts?: number;

  /** Methods eligible for retry. Defaults to the idempotent methods. */
  methods?: ReadonlyArray<string>;

  /** Status codes eligible for retry. Defaults to `[408, 425, 429, 500, 502, 503, 504]`. */
  statusCodes?: ReadonlyArray<number>;

  /** Base backoff in milliseconds. Defaults to `300`. */
  delay?: number;

  /** Upper bound for a single backoff, in milliseconds. Defaults to `30_000`. */
  maxDelay?: number;

  /** Backoff multiplier per attempt. Defaults to `2` (exponential). */
  backoffFactor?: number;

  /** Apply full jitter to the backoff. Defaults to `true`. */
  jitter?: boolean;

  /** Honour a `Retry-After` header when present. Defaults to `true`. */
  respectRetryAfter?: boolean;

  /** Overrides the built-in decision entirely. */
  shouldRetry?: (context: RetryContext) => boolean | Promise<boolean>;

  /** Called before each retry sleeps. Useful for logging and metrics. */
  onRetry?: (context: RetryContext) => void | Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Progress                                                                    */
/* -------------------------------------------------------------------------- */

/** A transfer progress report. */
export interface Progress {
  /** Bytes transferred so far. */
  loaded: number;
  /** Total bytes, when the size is known up front. */
  total?: number;
  /** Completion from 0 to 1. Present only when `total` is known. */
  ratio?: number;
  /**
   * Transfer rate estimate in bytes per second.
   *
   * `0` until enough time has elapsed to measure one, which on a fast local
   * transfer can mean the whole request.
   */
  rate: number;
  /** True on the final report for this transfer. */
  done: boolean;
}

/* -------------------------------------------------------------------------- */
/* Caching                                                                     */
/* -------------------------------------------------------------------------- */

/** A stored response. Plain data so it can be persisted or sent over a wire. */
export interface CacheEntry<T = unknown> {
  /** The parsed response body. */
  data: T;
  status: number;
  statusText: string;
  /** Response headers as entries, since `Headers` is not serializable. */
  headers: Array<[string, string]>;
  url: string;
  /** When this entry was written, as epoch ms. */
  storedAt: number;
  /** Fresh until this epoch ms; after it, stale-while-revalidate applies. */
  staleAt: number;
  /** Unusable after this epoch ms, except as a revalidation candidate. */
  expiresAt: number;
  /** `ETag`, for `If-None-Match` revalidation. */
  etag?: string;
  /** `Last-Modified`, for `If-Modified-Since` revalidation. */
  lastModified?: string;
}

/**
 * Backing store for the response cache.
 *
 * Methods may be sync or async, so a `Map`, `localStorage` and IndexedDB all
 * satisfy it.
 */
export interface CacheStore {
  get(key: string): CacheEntry | undefined | Promise<CacheEntry | undefined>;
  set(key: string, entry: CacheEntry): void | Promise<void>;
  delete(key: string): void | Promise<void>;
  clear(): void | Promise<void>;
  /** Optional. Enables predicate-based invalidation. */
  keys?(): string[] | Promise<string[]>;
}

/** Response cache policy. */
export interface CacheOptions {
  /** How long a stored response stays fresh, in ms. Defaults to `0`. */
  ttl?: number;

  /**
   * Extra window after `ttl` during which a stale response is served
   * immediately while a refresh runs in the background. Defaults to `0`.
   */
  staleWhileRevalidate?: number;

  /** Methods eligible for caching. Defaults to `["GET", "HEAD"]`. */
  methods?: ReadonlyArray<string>;

  /** Where entries live. Defaults to a shared in-memory LRU store. */
  store?: CacheStore;

  /**
   * Let the response's own `Cache-Control` override `ttl` and
   * `staleWhileRevalidate`, and honour `no-store`/`no-cache`. Defaults to `true`.
   */
  respectCacheControl?: boolean;

  /**
   * Send `If-None-Match` / `If-Modified-Since` for an expired entry that has a
   * validator, turning a refetch into a cheap `304`. Defaults to `true`.
   */
  revalidate?: boolean;

  /** Headers that vary the cache key. Defaults to accept, accept-language, authorization. */
  vary?: ReadonlyArray<string>;

  /** Overrides the cache key entirely. */
  key?: (request: ResolvedRequest) => string;
}

/* -------------------------------------------------------------------------- */
/* Circuit breaker                                                             */
/* -------------------------------------------------------------------------- */

/** Circuit breaker state. */
export type CircuitState = "closed" | "open" | "half-open";

/** Circuit breaker policy. */
export interface BreakerOptions {
  /** Consecutive failures that trip the circuit. Defaults to `5`. */
  failureThreshold?: number;

  /** How long the circuit stays open before a probe, in ms. Defaults to `30_000`. */
  resetTimeout?: number;

  /** Successful probes needed to close again. Defaults to `1`. */
  successThreshold?: number;

  /**
   * Groups requests that share a circuit. Defaults to the URL's origin, so one
   * failing host does not trip requests to another.
   */
  key?: (request: ResolvedRequest) => string;

  /** Decides whether an error counts against the circuit. 4xx does not, by default. */
  isFailure?: (error: unknown) => boolean;

  /** Called whenever a circuit changes state. */
  onStateChange?: (state: CircuitState, key: string) => void;
}

/* -------------------------------------------------------------------------- */
/* Deduplication                                                               */
/* -------------------------------------------------------------------------- */

/** In-flight request coalescing policy. */
export interface DedupOptions {
  /** Methods eligible for coalescing. Defaults to `["GET", "HEAD"]`. */
  methods?: ReadonlyArray<string>;

  /** Headers that vary the dedup key. Defaults to accept, accept-language, authorization. */
  vary?: ReadonlyArray<string>;

  /** Overrides the dedup key entirely. */
  key?: (request: ResolvedRequest) => string;
}

/* -------------------------------------------------------------------------- */
/* Streaming                                                                   */
/* -------------------------------------------------------------------------- */

/** A single Server-Sent Event. */
export interface ServerSentEvent {
  /** The `event:` field, or `"message"` when the server omits it. */
  event: string;
  /** The `data:` field, with multi-line payloads joined by newlines. */
  data: string;
  /** The `id:` field, when present. */
  id?: string;
  /** The `retry:` field in ms, when present. */
  retry?: number;
}

/* -------------------------------------------------------------------------- */
/* Schema validation                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The Standard Schema v1 interface.
 *
 * Declared structurally rather than imported, so the package keeps zero runtime
 * *and* zero type dependencies while working with Zod, Valibot and ArkType.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
  };
}

/** The result of a Standard Schema validation. */
export type StandardSchemaResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<StandardSchemaIssue> };

/** A single validation problem. */
export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
}

/** The output type a schema produces. */
export type InferSchema<S> = S extends StandardSchemaV1<unknown, infer Output> ? Output : never;

/** A registered interceptor handler pair. */
export interface Interceptor<V> {
  onFulfilled?: (value: V) => V | Promise<V>;
  onRejected?: (error: unknown) => unknown;
}

/** Registry for one interceptor stage. */
export interface InterceptorManager<V> {
  /** Registers a handler and returns its id, for use with {@link InterceptorManager.eject}. */
  use(
    onFulfilled?: (value: V) => V | Promise<V>,
    onRejected?: (error: unknown) => unknown,
  ): number;
  /** Removes a previously registered handler. */
  eject(id: number): void;
  /** Removes every handler. */
  clear(): void;
}

/** Request options carrying a schema, which drives the response type. */
export type WithSchema<S extends StandardSchemaV1> = Omit<RequestOptions, "schema"> & {
  schema: S;
};

/**
 * A streaming response.
 *
 * Identical to {@link CeleroResponse} except that `data` is an async iterable
 * consumed with `for await`, and the body is not read up front.
 */
export interface StreamResponse<T> extends Omit<CeleroResponse<never>, "data"> {
  data: AsyncIterable<T>;
}

/** Manual control over the response cache. */
export interface CacheController {
  /** Removes entries by URL, by method+URL, or by predicate over cache keys. */
  invalidate(
    target: string | { url: string; method?: string } | ((key: string) => boolean),
  ): Promise<void>;
  /** Empties the cache. */
  clear(): Promise<void>;
}

/** Read access and manual control over the circuit breaker. */
export interface CircuitBreakerController {
  /** Current state for a URL or an explicit circuit key. */
  stateOf(target: string): CircuitState;
  /** Forces every circuit closed. */
  reset(): void;
}

/** The HTTP client returned by {@link createClient}. */
export interface CeleroClient {
  /** Options this client was created with, after normalization. */
  readonly defaults: ClientOptions;

  /** Request and response interceptor registries. */
  readonly interceptors: {
    request: InterceptorManager<ResolvedRequest>;
    response: InterceptorManager<CeleroResponse>;
  };

  /**
   * Issues a request and resolves with the full response.
   *
   * Passing `schema` infers the response type from it; otherwise `<T>` is an
   * unchecked assertion about what the server returned.
   */
  request<S extends StandardSchemaV1>(
    url: string,
    options: WithSchema<S>,
  ): Promise<CeleroResponse<InferSchema<S>>>;
  request<T = unknown>(url: string, options?: RequestOptions<T>): Promise<CeleroResponse<T>>;

  get<S extends StandardSchemaV1>(
    url: string,
    options: WithSchema<S>,
  ): Promise<CeleroResponse<InferSchema<S>>>;
  get<T = unknown>(url: string, options?: RequestOptions<T>): Promise<CeleroResponse<T>>;

  delete<S extends StandardSchemaV1>(
    url: string,
    options: WithSchema<S>,
  ): Promise<CeleroResponse<InferSchema<S>>>;
  delete<T = unknown>(url: string, options?: RequestOptions<T>): Promise<CeleroResponse<T>>;

  head<T = unknown>(url: string, options?: RequestOptions<T>): Promise<CeleroResponse<T>>;

  options<T = unknown>(url: string, options?: RequestOptions<T>): Promise<CeleroResponse<T>>;

  post<S extends StandardSchemaV1>(
    url: string,
    body: unknown,
    options: WithSchema<S>,
  ): Promise<CeleroResponse<InferSchema<S>>>;
  post<T = unknown>(
    url: string,
    body?: unknown,
    options?: RequestOptions<T>,
  ): Promise<CeleroResponse<T>>;

  put<S extends StandardSchemaV1>(
    url: string,
    body: unknown,
    options: WithSchema<S>,
  ): Promise<CeleroResponse<InferSchema<S>>>;
  put<T = unknown>(
    url: string,
    body?: unknown,
    options?: RequestOptions<T>,
  ): Promise<CeleroResponse<T>>;

  patch<S extends StandardSchemaV1>(
    url: string,
    body: unknown,
    options: WithSchema<S>,
  ): Promise<CeleroResponse<InferSchema<S>>>;
  patch<T = unknown>(
    url: string,
    body?: unknown,
    options?: RequestOptions<T>,
  ): Promise<CeleroResponse<T>>;

  /** Opens a Server-Sent Events stream and yields each event as it arrives. */
  sse(url: string, options?: RequestOptions): Promise<StreamResponse<ServerSentEvent>>;

  /** Opens an NDJSON stream and yields each line as parsed JSON. */
  ndjson<S extends StandardSchemaV1>(
    url: string,
    options: WithSchema<S>,
  ): Promise<StreamResponse<InferSchema<S>>>;
  ndjson<T = unknown>(
    url: string,
    options?: RequestOptions<T>,
  ): Promise<StreamResponse<T>>;

  /** Manual control over the response cache. */
  readonly cache: CacheController;

  /** Read access and manual control over the circuit breaker. */
  readonly breaker: CircuitBreakerController;

  /**
   * Creates a child client that inherits this client's defaults and
   * interceptors, with the given overrides applied on top.
   */
  extend(options?: ClientOptions): CeleroClient;
}

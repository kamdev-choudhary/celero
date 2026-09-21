/**
 * Public type surface for FetchFlow.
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
  | "stream";

/** Strategy used to encode array values in a query string. */
export type ArrayFormat = "repeat" | "brackets" | "comma" | "indices";

/** A value that can appear in a query string. */
export type QueryValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | ReadonlyArray<string | number | boolean | Date | null | undefined>;

/** Query parameters accepted by {@link RequestOptions.params}. */
export type QueryParams = Record<string, QueryValue> | URLSearchParams | string;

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
export interface FetchFlowResponse<T = unknown> {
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

/** The HTTP client returned by {@link createClient}. */
export interface fetchflowClient {
  /** Options this client was created with, after normalization. */
  readonly defaults: ClientOptions;

  /** Request and response interceptor registries. */
  readonly interceptors: {
    request: InterceptorManager<ResolvedRequest>;
    response: InterceptorManager<FetchFlowResponse>;
  };

  /** Issues a request and resolves with the full response. */
  request<T = unknown>(
    url: string,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;

  get<T = unknown>(
    url: string,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;
  delete<T = unknown>(
    url: string,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;
  head<T = unknown>(
    url: string,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;
  options<T = unknown>(
    url: string,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;

  post<T = unknown>(
    url: string,
    body?: unknown,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;
  put<T = unknown>(
    url: string,
    body?: unknown,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;
  patch<T = unknown>(
    url: string,
    body?: unknown,
    options?: RequestOptions<T>,
  ): Promise<FetchFlowResponse<T>>;

  /**
   * Creates a child client that inherits this client's defaults and
   * interceptors, with the given overrides applied on top.
   */
  extend(options?: ClientOptions): fetchflowClient;
}

/**
 * Celero — production networking, built on Fetch.
 *
 * @packageDocumentation
 */

export { createClient, celero } from "./client.js";

export { celero as default } from "./client.js";

export {
  ErrorCode,
  CircuitOpenError,
  isCircuitOpenError,
  CeleroError,
  HttpError,
  TimeoutError,
  NetworkError,
  CanceledError,
  ParseError,
  ConfigError,
  isCeleroError,
  isHttpError,
  isTimeoutError,
  isNetworkError,
  isCanceledError,
  isParseError,
} from "./errors.js";

export { InterceptorRegistry } from "./interceptors.js";

export { CircuitBreaker, defaultBreakerKey, defaultIsFailure } from "./core/breaker.js";
export {
  MemoryCacheStore,
  DEFAULT_CACHE_METHODS,
  parseMaxAge,
  parseStaleWhileRevalidate,
} from "./core/cache.js";
export { Deduper } from "./core/dedup.js";
export { DEFAULT_VARY_HEADERS, requestKey } from "./core/key.js";
export { parseNDJSON, parseSSE } from "./core/stream.js";
export { TIMEOUT_REASON } from "./core/signal.js";
export { countStream, sizeOf, withDownloadProgress } from "./core/progress.js";

export {
  DEFAULT_RETRY_METHODS,
  DEFAULT_RETRY_STATUS_CODES,
  computeBackoff,
  parseRetryAfter,
} from "./core/retry.js";

export {
  buildURL,
  isAbsoluteURL,
  joinURL,
  toSearchParams,
} from "./core/url.js";
export { mergeHeaders, normalizeHeaders } from "./core/headers.js";
export { defaultValidateStatus, mergeOptions } from "./core/config.js";

export type {
  ArrayFormat,
  BreakerOptions,
  CacheController,
  CacheEntry,
  CacheOptions,
  CacheStore,
  CircuitBreakerController,
  CircuitState,
  DedupOptions,
  InferSchema,
  Progress,
  QueryObject,
  QueryScalar,
  ServerSentEvent,
  StandardSchemaIssue,
  StandardSchemaResult,
  StandardSchemaV1,
  StreamResponse,
  WithSchema,
  ClientOptions,
  CeleroClient,
  CeleroResponse,
  FetchLike,
  HeadersInit_ as HeadersInput,
  HttpMethod,
  Interceptor,
  InterceptorManager,
  QueryParams,
  QueryValue,
  RequestOptions,
  ResolvedRequest,
  ResponseType,
  RetryContext,
  RetryOptions,
} from "./types.js";

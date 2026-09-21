/**
 * FetchFlow — production networking, built on Fetch.
 *
 * @packageDocumentation
 */

export { createClient, fetchFlow } from "./client.js";

export {
  ErrorCode,
  FetchFlowError,
  HttpError,
  TimeoutError,
  NetworkError,
  CanceledError,
  ParseError,
  ConfigError,
  isFetchFlowError,
  isHttpError,
  isTimeoutError,
  isNetworkError,
  isCanceledError,
  isParseError,
} from "./errors.js";

export { InterceptorRegistry } from "./interceptors.js";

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
  ClientOptions,
  fetchflowClient,
  FetchFlowResponse,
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

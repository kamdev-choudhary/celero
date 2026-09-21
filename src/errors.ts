import type { FetchFlowResponse, ResolvedRequest } from "./types.js";

/** Stable, machine-readable discriminators for every failure mode. */
export const ErrorCode = {
  /** The response arrived but its status failed `validateStatus`. */
  HttpStatus: "ERR_HTTP_STATUS",
  /** The request exceeded its `timeout`. */
  Timeout: "ERR_TIMEOUT",
  /** The request never reached the server: DNS, TLS, offline, CORS. */
  Network: "ERR_NETWORK",
  /** The caller's `AbortSignal` fired. */
  Canceled: "ERR_CANCELED",
  /** The response body could not be decoded as the requested type. */
  Parse: "ERR_PARSE",
  /** The request was rejected before dispatch because the config is invalid. */
  Config: "ERR_CONFIG",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * Base class for every error FetchFlow throws.
 *
 * Catching this one type is enough to distinguish "the library failed" from
 * "something else in my code failed", and {@link FetchFlowError.code} tells you
 * which failure it was without string-matching messages.
 */
export class FetchFlowError extends Error {
  override readonly name: string = "FetchFlowError";

  /** Stable discriminator. See {@link ErrorCode}. */
  readonly code: ErrorCode;

  /** The request that failed, after interceptors and normalization. */
  readonly request: ResolvedRequest | undefined;

  constructor(
    message: string,
    code: ErrorCode,
    request?: ResolvedRequest,
    options?: { cause?: unknown },
  ) {
    super(message, options as ErrorOptions);
    this.code = code;
    this.request = request;
    // Required for `instanceof` to survive transpilation to ES5 targets.
    Object.setPrototypeOf(this, new.target.prototype);
  }

  /** A structured, log-friendly view of the failure. */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      method: this.request?.method,
      url: this.request?.url,
      attempt: this.request?.attempt,
    };
  }
}

/** Thrown when a response arrives with a status that failed `validateStatus`. */
export class HttpError<T = unknown> extends FetchFlowError {
  override readonly name = "HttpError";

  /** The full response, including the parsed error body in `response.data`. */
  readonly response: FetchFlowResponse<T>;

  /** Shorthand for `response.status`. */
  readonly status: number;

  constructor(message: string, response: FetchFlowResponse<T>, request: ResolvedRequest) {
    super(message, ErrorCode.HttpStatus, request);
    this.response = response;
    this.status = response.status;
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), status: this.status, data: this.response.data };
  }
}

/** Thrown when a request exceeds its configured `timeout`. */
export class TimeoutError extends FetchFlowError {
  override readonly name = "TimeoutError";

  /** The timeout that elapsed, in milliseconds. */
  readonly timeout: number;

  constructor(timeout: number, request: ResolvedRequest) {
    super(
      `Request to ${request.url} timed out after ${timeout}ms`,
      ErrorCode.Timeout,
      request,
    );
    this.timeout = timeout;
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), timeout: this.timeout };
  }
}

/** Thrown when the request never reached the server. */
export class NetworkError extends FetchFlowError {
  override readonly name = "NetworkError";

  constructor(request: ResolvedRequest, cause?: unknown) {
    super(
      `Network request to ${request.url} failed`,
      ErrorCode.Network,
      request,
      { cause },
    );
  }
}

/** Thrown when the caller's `AbortSignal` fires. */
export class CanceledError extends FetchFlowError {
  override readonly name = "CanceledError";

  constructor(request: ResolvedRequest, cause?: unknown) {
    super(`Request to ${request.url} was canceled`, ErrorCode.Canceled, request, {
      cause,
    });
  }
}

/** Thrown when the response body could not be decoded as the requested type. */
export class ParseError extends FetchFlowError {
  override readonly name = "ParseError";

  /** The response whose body failed to decode. Its body is already consumed. */
  readonly response: Response;

  constructor(message: string, response: Response, request: ResolvedRequest, cause?: unknown) {
    super(message, ErrorCode.Parse, request, { cause });
    this.response = response;
  }
}

/** Thrown before dispatch when the request configuration is unusable. */
export class ConfigError extends FetchFlowError {
  override readonly name = "ConfigError";

  constructor(message: string, request?: ResolvedRequest) {
    super(message, ErrorCode.Config, request);
  }
}

/** Narrows an unknown caught value to a {@link FetchFlowError}. */
export function isFetchFlowError(value: unknown): value is FetchFlowError {
  return value instanceof FetchFlowError;
}

/** Narrows an unknown caught value to an {@link HttpError}. */
export function isHttpError<T = unknown>(value: unknown): value is HttpError<T> {
  return value instanceof HttpError;
}

/** Narrows an unknown caught value to a {@link TimeoutError}. */
export function isTimeoutError(value: unknown): value is TimeoutError {
  return value instanceof TimeoutError;
}

/** Narrows an unknown caught value to a {@link NetworkError}. */
export function isNetworkError(value: unknown): value is NetworkError {
  return value instanceof NetworkError;
}

/** Narrows an unknown caught value to a {@link CanceledError}. */
export function isCanceledError(value: unknown): value is CanceledError {
  return value instanceof CanceledError;
}

/** Narrows an unknown caught value to a {@link ParseError}. */
export function isParseError(value: unknown): value is ParseError {
  return value instanceof ParseError;
}

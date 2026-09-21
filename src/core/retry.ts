import type { RetryContext, RetryOptions } from "../types.js";

/**
 * Methods retried by default.
 *
 * Only idempotent methods are included: replaying a `POST` can create a second
 * order, so opting in is the caller's decision, never ours.
 */
export const DEFAULT_RETRY_METHODS: ReadonlyArray<string> = [
  "GET",
  "HEAD",
  "OPTIONS",
  "PUT",
  "DELETE",
];

/** Statuses that indicate a transient failure worth retrying. */
export const DEFAULT_RETRY_STATUS_CODES: ReadonlyArray<number> = [
  408, // Request Timeout
  425, // Too Early
  429, // Too Many Requests
  500, // Internal Server Error
  502, // Bad Gateway
  503, // Service Unavailable
  504, // Gateway Timeout
];

/** A retry policy with every field filled in. */
export interface ResolvedRetryOptions {
  attempts: number;
  methods: ReadonlyArray<string>;
  statusCodes: ReadonlyArray<number>;
  delay: number;
  maxDelay: number;
  backoffFactor: number;
  jitter: boolean;
  respectRetryAfter: boolean;
  shouldRetry: ((context: RetryContext) => boolean | Promise<boolean>) | undefined;
  onRetry: ((context: RetryContext) => void | Promise<void>) | undefined;
}

const NO_RETRY: ResolvedRetryOptions = {
  attempts: 0,
  methods: DEFAULT_RETRY_METHODS,
  statusCodes: DEFAULT_RETRY_STATUS_CODES,
  delay: 300,
  maxDelay: 30_000,
  backoffFactor: 2,
  jitter: true,
  respectRetryAfter: true,
  shouldRetry: undefined,
  onRetry: undefined,
};

/** Expands the shorthand forms of `retry` into a full policy. */
export function resolveRetryOptions(
  retry: RetryOptions | number | false | undefined,
): ResolvedRetryOptions {
  if (retry === undefined || retry === false) return NO_RETRY;
  if (typeof retry === "number") return { ...NO_RETRY, attempts: Math.max(0, retry) };

  return {
    ...NO_RETRY,
    ...retry,
    attempts: Math.max(0, retry.attempts ?? 0),
    methods: retry.methods ?? NO_RETRY.methods,
    statusCodes: retry.statusCodes ?? NO_RETRY.statusCodes,
  };
}

/**
 * Reads a `Retry-After` header, which may be seconds or an HTTP date.
 *
 * Returns `undefined` for anything unparseable so a malformed header degrades
 * to normal backoff instead of failing the request.
 */
export function parseRetryAfter(header: string | null, now: number = Date.now()): number | undefined {
  if (!header) return undefined;

  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);

  const date = Date.parse(header);
  if (Number.isNaN(date)) return undefined;

  return Math.max(0, date - now);
}

/**
 * Exponential backoff with full jitter, capped at `maxDelay`.
 *
 * Jitter is on by default because synchronized clients retrying on identical
 * schedules is what turns a brief outage into a thundering herd.
 */
export function computeBackoff(
  attempt: number,
  options: ResolvedRetryOptions,
  retryAfter?: number,
): number {
  if (retryAfter !== undefined && options.respectRetryAfter) {
    return Math.min(retryAfter, options.maxDelay);
  }

  const exponential = options.delay * options.backoffFactor ** (attempt - 1);
  const capped = Math.min(exponential, options.maxDelay);

  return options.jitter ? Math.random() * capped : capped;
}

/** The built-in decision, used whenever `shouldRetry` is not supplied. */
export function defaultShouldRetry(
  context: RetryContext,
  options: ResolvedRetryOptions,
): boolean {
  if (!options.methods.includes(context.request.method)) return false;

  if (context.response) return options.statusCodes.includes(context.response.status);

  // No response means a transport failure, which is the canonical retry case.
  return context.error !== undefined;
}

import { mergeHeaders } from "./headers.js";
import type { ClientOptions, RequestOptions, RetryOptions } from "../types.js";

/** The default `validateStatus`: 2xx resolves, everything else throws. */
export function defaultValidateStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function mergeRetry(
  base: RetryOptions | number | false | undefined,
  override: RetryOptions | number | false | undefined,
): RetryOptions | number | false | undefined {
  if (override === undefined) return base;
  // Two policy objects merge field by field so a request can tune one knob
  // without restating the client's whole policy.
  if (typeof base === "object" && base !== null && typeof override === "object" && override !== null) {
    return { ...base, ...override };
  }
  return override;
}

/**
 * Layers per-request options over client defaults.
 *
 * Headers, meta and `fetchOptions` merge; everything else is replaced, which
 * keeps overriding a single value predictable.
 */
export function mergeOptions(
  defaults: ClientOptions,
  overrides: RequestOptions = {},
): ClientOptions {
  return {
    ...defaults,
    ...overrides,
    headers: mergeHeaders(defaults.headers, overrides.headers),
    meta: { ...defaults.meta, ...overrides.meta },
    fetchOptions: { ...defaults.fetchOptions, ...overrides.fetchOptions },
    retry: mergeRetry(defaults.retry, overrides.retry),
  };
}

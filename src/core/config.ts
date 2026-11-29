import { mergeHeaders } from "./headers.js";
import type { ClientOptions, RequestOptions } from "../types.js";

/** The default `validateStatus`: 2xx resolves, everything else throws. */
export function defaultValidateStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

const ACCEPT_ANY_STATUS = (): boolean => true;

/** Expands `validateStatus`: `null` accepts every status, unset means 2xx. */
export function resolveValidateStatus(
  option: ClientOptions["validateStatus"],
): (status: number) => boolean {
  if (option === null) return ACCEPT_ANY_STATUS;
  return option ?? defaultValidateStatus;
}

/**
 * Merges one policy option.
 *
 * Two objects merge field by field, so a request can tune a single knob
 * without restating the client's whole policy. Anything else replaces.
 */
function mergePolicy<T>(base: T | undefined, override: T | undefined): T | undefined {
  if (override === undefined) return base;
  if (
    typeof base === "object" &&
    base !== null &&
    typeof override === "object" &&
    override !== null
  ) {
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
    retry: mergePolicy(defaults.retry, overrides.retry),
    responseCache: mergePolicy(defaults.responseCache, overrides.responseCache),
    dedup: mergePolicy(defaults.dedup, overrides.dedup),
    breaker: mergePolicy(defaults.breaker, overrides.breaker),
  };
}

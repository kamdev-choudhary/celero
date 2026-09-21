import type { HeadersInit_ } from "../types.js";

/**
 * Normalizes any accepted header input into a lowercase-keyed record.
 *
 * A record is easier to merge and diff than `Headers`, and lowercasing keys up
 * front makes `Content-Type` and `content-type` the same header everywhere.
 */
export function normalizeHeaders(
  input: HeadersInit_ | undefined,
): Record<string, string | undefined> {
  if (!input) return {};

  const out: Record<string, string | undefined> = {};

  if (input instanceof Headers) {
    input.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }

  if (Array.isArray(input)) {
    for (const entry of input) {
      const [key, value] = entry;
      if (key) out[key.toLowerCase()] = value;
    }
    return out;
  }

  for (const [key, value] of Object.entries(input)) {
    // `null`/`undefined` are meaningful: they delete an inherited header.
    out[key.toLowerCase()] = value === null || value === undefined ? undefined : String(value);
  }
  return out;
}

/**
 * Merges header layers left to right.
 *
 * A later layer overrides an earlier one, and setting a header to
 * `null`/`undefined` removes it — which is how a single request opts out of a
 * client-wide header such as `Authorization`.
 */
export function mergeHeaders(
  ...layers: Array<HeadersInit_ | undefined>
): Record<string, string> {
  const merged: Record<string, string | undefined> = {};

  for (const layer of layers) {
    Object.assign(merged, normalizeHeaders(layer));
  }

  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

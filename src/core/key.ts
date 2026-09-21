import type { ResolvedRequest } from "../types.js";

/**
 * Headers that take part in a cache/dedup key by default.
 *
 * `authorization` is included deliberately: without it, two users sharing a
 * client would share cache entries, which is a data leak rather than a
 * performance trade-off. The cost is a cache miss after a token refresh.
 */
export const DEFAULT_VARY_HEADERS: ReadonlyArray<string> = [
  "accept",
  "accept-language",
  "authorization",
];

/**
 * Builds a stable identity for a request.
 *
 * Two requests share a key only when the method, URL and every varying header
 * match, so a key collision cannot serve one caller another's response. The
 * key is JSON so that separators inside a header value cannot forge one.
 */
export function requestKey(
  request: ResolvedRequest,
  vary: ReadonlyArray<string> = DEFAULT_VARY_HEADERS,
): string {
  const varied = vary
    .map((name) => name.toLowerCase())
    .sort()
    .map((name) => [name, request.headers[name] ?? ""]);

  return JSON.stringify([request.method, request.url, varied]);
}

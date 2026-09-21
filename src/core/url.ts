import type { ArrayFormat, QueryParams, QueryValue } from "../types.js";

const ABSOLUTE_URL = /^(?:[a-z][a-z\d+\-.]*:)?\/\//i;

/** True when `url` carries its own origin and must not inherit `baseURL`. */
export function isAbsoluteURL(url: string): boolean {
  return ABSOLUTE_URL.test(url);
}

/**
 * Joins a base URL and a path with exactly one slash between them.
 *
 * Absolute paths win outright, so a single client can still reach a
 * different origin for one call.
 */
export function joinURL(baseURL: string | undefined, path: string): string {
  if (!baseURL || isAbsoluteURL(path)) return path;
  if (!path) return baseURL;
  return `${baseURL.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function encodeValue(value: string | number | boolean | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function appendKey(
  search: URLSearchParams,
  key: string,
  value: QueryValue,
  arrayFormat: ArrayFormat,
): void {
  // `null` and `undefined` drop the key entirely rather than sending "null".
  if (value === null || value === undefined) return;

  if (Array.isArray(value)) {
    const items = value.filter((item) => item !== null && item !== undefined) as Array<
      string | number | boolean | Date
    >;
    if (items.length === 0) return;

    switch (arrayFormat) {
      case "comma":
        search.append(key, items.map(encodeValue).join(","));
        return;
      case "brackets":
        for (const item of items) search.append(`${key}[]`, encodeValue(item));
        return;
      case "indices":
        items.forEach((item, index) => search.append(`${key}[${index}]`, encodeValue(item)));
        return;
      case "repeat":
      default:
        for (const item of items) search.append(key, encodeValue(item));
        return;
    }
  }

  search.append(key, encodeValue(value as string | number | boolean | Date));
}

/**
 * Normalizes any accepted query input into `URLSearchParams`.
 *
 * Accepting strings and `URLSearchParams` alongside plain objects means callers
 * never have to pre-encode, and merging stays a single code path.
 */
export function toSearchParams(
  params: QueryParams | undefined,
  arrayFormat: ArrayFormat = "repeat",
): URLSearchParams {
  if (!params) return new URLSearchParams();
  if (typeof params === "string") return new URLSearchParams(params);
  if (params instanceof URLSearchParams) return new URLSearchParams(params);

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    appendKey(search, key, value, arrayFormat);
  }
  return search;
}

/**
 * Builds the final request URL.
 *
 * Params from the client and the call site are merged, with call-site params
 * taking precedence over an inherited key of the same name. Params already
 * present in the path string are preserved.
 */
export function buildURL(
  baseURL: string | undefined,
  path: string,
  clientParams: QueryParams | undefined,
  requestParams: QueryParams | undefined,
  arrayFormat: ArrayFormat = "repeat",
): string {
  const joined = joinURL(baseURL, path);
  const merged = toSearchParams(clientParams, arrayFormat);
  const overrides = toSearchParams(requestParams, arrayFormat);

  // Drop inherited values for any key the caller supplied, so a per-request
  // param replaces the client default instead of stacking on top of it.
  for (const key of new Set(overrides.keys())) merged.delete(key);
  for (const [key, value] of overrides) merged.append(key, value);

  const query = merged.toString();
  if (!query) return joined;

  const separator = joined.includes("?") ? "&" : "?";
  return `${joined}${separator}${query}`;
}

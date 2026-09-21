import { ConfigError } from "../errors.js";
import type { ArrayFormat, QueryParams } from "../types.js";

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

/** True for a plain object that should be walked as nested query params. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value) || value instanceof Date) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Guards against cycles and pathological nesting in caller-supplied params. */
const MAX_PARAM_DEPTH = 8;

function appendArray(
  search: URLSearchParams,
  key: string,
  value: ReadonlyArray<unknown>,
  arrayFormat: ArrayFormat,
  depth: number,
): void {
  const items = value.filter((item) => item !== null && item !== undefined);
  if (items.length === 0) return;

  // Objects inside an array always use indices; there is no unambiguous way to
  // express them with the flat formats.
  if (items.some(isPlainObject)) {
    items.forEach((item, index) => appendKey(search, `${key}[${index}]`, item, arrayFormat, depth + 1));
    return;
  }

  const scalars = items as Array<string | number | boolean | Date>;
  switch (arrayFormat) {
    case "comma":
      search.append(key, scalars.map(encodeValue).join(","));
      return;
    case "brackets":
      for (const item of scalars) search.append(`${key}[]`, encodeValue(item));
      return;
    case "indices":
      scalars.forEach((item, index) => search.append(`${key}[${index}]`, encodeValue(item)));
      return;
    case "repeat":
    default:
      for (const item of scalars) search.append(key, encodeValue(item));
      return;
  }
}

function appendKey(
  search: URLSearchParams,
  key: string,
  value: unknown,
  arrayFormat: ArrayFormat,
  depth = 0,
): void {
  // `null` and `undefined` drop the key entirely rather than sending "null".
  if (value === null || value === undefined) return;
  if (depth > MAX_PARAM_DEPTH) return;

  if (Array.isArray(value)) {
    appendArray(search, key, value, arrayFormat, depth);
    return;
  }

  // Nested objects use bracket notation, which is what JSON:API and
  // Rails-style backends expect: filter[status]=open.
  if (isPlainObject(value)) {
    for (const [childKey, childValue] of Object.entries(value)) {
      appendKey(search, `${key}[${childKey}]`, childValue, arrayFormat, depth + 1);
    }
    return;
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

const PATH_PARAM = /:([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * Substitutes `:name` placeholders in a path.
 *
 * Values are percent-encoded, so an id containing a slash or a query character
 * cannot break out of its path segment.
 */
export function applyPathParams(
  path: string,
  params: Record<string, string | number | boolean> | undefined,
): string {
  if (!params) return path;

  return path.replace(PATH_PARAM, (match, name: string) => {
    const value = params[name];
    if (value === undefined || value === null) {
      throw new ConfigError(`Missing path parameter ":${name}" for ${path}`);
    }
    return encodeURIComponent(String(value));
  });
}

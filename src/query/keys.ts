/** A query key. Arrays keep keys composable and partially matchable. */
export type QueryKey = ReadonlyArray<unknown>;

/**
 * Serializes a value deterministically.
 *
 * Object keys are sorted so `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` produce the
 * same hash — otherwise two identical queries would occupy separate cache
 * entries depending on how the caller happened to write the object.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());

  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);

  return `{${entries.join(",")}}`;
}

/** Produces the cache identity for a query key. */
export function hashKey(key: QueryKey): string {
  return stableStringify(key);
}

/**
 * True when `key` starts with every element of `prefix`.
 *
 * This is what makes `invalidateQueries(["users"])` reach `["users", 1]` and
 * `["users", 1, "posts"]` without listing them.
 */
export function matchesPrefix(key: QueryKey, prefix: QueryKey): boolean {
  if (prefix.length > key.length) return false;
  return prefix.every((part, index) => hashKey([part]) === hashKey([key[index]]));
}

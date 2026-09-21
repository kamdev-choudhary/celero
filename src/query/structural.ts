function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Returns `previous` wherever it is deeply equal to `next`.
 *
 * A refetch that returns identical JSON produces a brand-new object graph, and
 * a UI comparing by reference would re-render everything. Reusing the previous
 * references means only the parts that actually changed get new identities, so
 * `===` checks and memoized components keep working across refetches.
 */
export function replaceEqualDeep<T>(previous: unknown, next: T): T {
  if (previous === next) return previous as T;

  const bothArrays = Array.isArray(previous) && Array.isArray(next);
  const bothObjects = !bothArrays && isPlainObject(previous) && isPlainObject(next);
  if (!bothArrays && !bothObjects) return next;

  const previousItems = previous as Record<string, unknown>;
  const nextItems = next as unknown as Record<string, unknown>;

  const previousKeys = Object.keys(previousItems);
  const nextKeys = Object.keys(nextItems);

  const copy = (bothArrays ? [] : {}) as Record<string, unknown>;
  let equalCount = 0;

  for (const key of nextKeys) {
    const merged = replaceEqualDeep(previousItems[key], nextItems[key]);
    copy[key] = merged;
    if (merged === previousItems[key] && key in previousItems) equalCount += 1;
  }

  // Every key matched and neither side has extras: the whole branch is
  // unchanged, so hand back the original reference.
  return (previousKeys.length === nextKeys.length && equalCount === nextKeys.length
    ? previous
    : copy) as T;
}

/**
 * True for a plain object — one whose prototype is `Object.prototype` or null.
 *
 * The prototype test alone already rejects arrays, dates, maps and every class
 * instance, which is why there are no extra special cases here.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

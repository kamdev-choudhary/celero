import type { ResolvedRequest } from "../types.js";

/** Methods that must never carry a request body. */
const BODYLESS_METHODS = new Set(["GET", "HEAD"]);

function isBinaryBody(value: unknown): boolean {
  return (
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    (typeof Blob !== "undefined" && value instanceof Blob) ||
    (typeof ReadableStream !== "undefined" && value instanceof ReadableStream)
  );
}

/**
 * True for values `fetch` already knows how to send.
 *
 * These are handed over untouched so the runtime can set the right
 * `Content-Type` itself — notably the multipart boundary for `FormData`.
 */
function isNativeBody(value: unknown): boolean {
  return (
    typeof value === "string" ||
    (typeof FormData !== "undefined" && value instanceof FormData) ||
    value instanceof URLSearchParams ||
    isBinaryBody(value)
  );
}

export interface EncodedBody {
  body: BodyInit | undefined;
  /** Content type to apply, unless the caller already set one. */
  contentType?: string;
}

/**
 * Encodes a caller-supplied body for `fetch`.
 *
 * Plain objects and arrays become JSON, because that is what the overwhelming
 * majority of calls want and writing `JSON.stringify` by hand on every request
 * is exactly the boilerplate this library exists to remove.
 */
export function encodeBody(body: unknown, method: string): EncodedBody {
  if (body === undefined || body === null) return { body: undefined };

  if (BODYLESS_METHODS.has(method)) return { body: undefined };

  if (typeof body === "string") return { body };

  if (isNativeBody(body)) {
    // `URLSearchParams` gets its form content type from the runtime; the rest
    // are opaque bytes we must not label.
    return { body: body as BodyInit };
  }

  return {
    body: JSON.stringify(body),
    contentType: "application/json",
  };
}

/** True when this request may legally carry a body. */
export function methodAllowsBody(method: string): boolean {
  return !BODYLESS_METHODS.has(method);
}

/** Applies `transformRequest`, if the caller supplied one. */
export function applyRequestTransform(
  encoded: BodyInit | undefined,
  request: ResolvedRequest,
): BodyInit | undefined {
  const transform = request.options.transformRequest;
  return transform ? transform(encoded, request) : encoded;
}

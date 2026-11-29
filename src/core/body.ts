import type { ResolvedRequest } from "../types.js";

/** Methods that must never carry a request body. */
const BODYLESS_METHODS = new Set(["GET", "HEAD"]);

/* -------------------------------------------------------------------------- */
/* Body classification                                                         */
/*                                                                             */
/* `Blob`, `FormData` and `ReadableStream` are not globals on every runtime,   */
/* so each check guards the constructor before using `instanceof`. Keeping     */
/* them in one place is what stops encoding, progress and retry from drifting  */
/* apart on what counts as which kind of body.                                 */
/* -------------------------------------------------------------------------- */

export function isStreamBody(value: unknown): value is ReadableStream<Uint8Array> {
  return typeof ReadableStream !== "undefined" && value instanceof ReadableStream;
}

export function isBlobBody(value: unknown): value is Blob {
  return typeof Blob !== "undefined" && value instanceof Blob;
}

export function isFormDataBody(value: unknown): value is FormData {
  return typeof FormData !== "undefined" && value instanceof FormData;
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
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    value instanceof URLSearchParams ||
    isBlobBody(value) ||
    isFormDataBody(value) ||
    isStreamBody(value)
  );
}

/**
 * The bytes of an in-memory body, or `undefined` when they are not available
 * without encoding (`FormData`) or consuming (`Blob`, streams).
 */
export function toBytes(body: BodyInit | undefined): Uint8Array | undefined {
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString());
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  return undefined;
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
  if (!methodAllowsBody(method)) return { body: undefined };

  // `URLSearchParams` gets its form content type from the runtime; the rest
  // are opaque bytes we must not label.
  if (isNativeBody(body)) return { body: body as BodyInit };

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

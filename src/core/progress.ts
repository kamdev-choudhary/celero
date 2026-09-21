import type { Progress } from "../types.js";

/** Bytes pushed per chunk when streaming an in-memory body. */
const CHUNK_SIZE = 64 * 1024;

/** Measures a body up front, when its size is knowable without buffering. */
export function sizeOf(body: BodyInit | undefined): number | undefined {
  if (body === undefined || body === null) return 0;
  if (typeof body === "string") return new TextEncoder().encode(body).byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
  if (body instanceof URLSearchParams) {
    return new TextEncoder().encode(body.toString()).byteLength;
  }
  // FormData is encoded with a generated boundary, and a ReadableStream has no
  // length at all. Both report progress without a total.
  return undefined;
}

/** Builds a reporter that tracks totals and transfer rate. */
function reporter(
  total: number | undefined,
  onProgress: (progress: Progress) => void,
): (loaded: number, done: boolean) => void {
  const startedAt = Date.now();

  return (loaded, done) => {
    const elapsed = (Date.now() - startedAt) / 1000;
    const progress: Progress = {
      loaded,
      done,
      // Always a number rather than sometimes-absent: a fast local transfer can
      // complete inside a single clock tick, and callers should not have to
      // handle `rate` being undefined only on quick requests.
      rate: elapsed > 0 ? Math.round(loaded / elapsed) : 0,
      ...(total !== undefined ? { total, ratio: total === 0 ? 1 : loaded / total } : {}),
    };
    onProgress(progress);
  };
}

/** Pipes a stream through a counter, reporting as bytes flow. */
export function countStream(
  source: ReadableStream<Uint8Array>,
  total: number | undefined,
  onProgress: (progress: Progress) => void,
): ReadableStream<Uint8Array> {
  const report = reporter(total, onProgress);
  let loaded = 0;

  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        report(loaded, false);
        controller.enqueue(chunk);
      },
      flush() {
        report(loaded, true);
      },
    }),
  );
}

/** Slices an in-memory buffer into a stream, so progress ticks more than once. */
function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + CHUNK_SIZE));
      offset += CHUNK_SIZE;
    },
  });
}

/** True when a body can be turned into a stream more than once. */
export function isReplayableBody(body: BodyInit | undefined): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body === "string") return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  if (body instanceof URLSearchParams) return true;
  if (typeof FormData !== "undefined" && body instanceof FormData) return true;
  return false;
}

/**
 * Rewrites a body so upload progress can be observed.
 *
 * The Fetch standard has no upload progress event, but a `ReadableStream` body
 * is *pulled* by the transport — so counting bytes as they leave the stream is
 * a genuine measure of what has been handed to the connection.
 *
 * Returns `undefined` when the body cannot be observed.
 */
export function toCountedBody(
  body: BodyInit | undefined,
  onProgress: (progress: Progress) => void,
): { body: BodyInit; total: number | undefined; contentType?: string } | undefined {
  if (body === undefined || body === null) return undefined;

  // Already a stream: count it as it is consumed.
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) {
    return { body: countStream(body as ReadableStream<Uint8Array>, undefined, onProgress), total: undefined };
  }

  // FormData has to be encoded before it can be streamed. Letting `Request` do
  // it gives both the multipart stream and the boundary-bearing content type,
  // without reimplementing the encoding.
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const encoded = new Request("http://localhost", { method: "POST", body });
    const stream = encoded.body;
    if (!stream) return undefined;
    return {
      body: countStream(stream as ReadableStream<Uint8Array>, undefined, onProgress),
      total: undefined,
      contentType: encoded.headers.get("content-type") ?? undefined,
    };
  }

  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return {
      body: countStream(body.stream() as ReadableStream<Uint8Array>, body.size, onProgress),
      total: body.size,
    };
  }

  const bytes =
    typeof body === "string"
      ? new TextEncoder().encode(body)
      : body instanceof URLSearchParams
        ? new TextEncoder().encode(body.toString())
        : body instanceof ArrayBuffer
          ? new Uint8Array(body)
          : ArrayBuffer.isView(body)
            ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
            : undefined;

  if (!bytes) return undefined;

  return {
    body: countStream(streamBytes(bytes), bytes.byteLength, onProgress),
    total: bytes.byteLength,
  };
}

/**
 * Wraps a response so download progress can be observed.
 *
 * Unlike uploads this is universally supported, because response bodies have
 * been streams since the Fetch standard shipped.
 */
export function withDownloadProgress(
  response: Response,
  onProgress: (progress: Progress) => void,
): Response {
  if (!response.body) return response;

  const header = response.headers.get("content-length");
  const total = header !== null && Number.isFinite(Number(header)) ? Number(header) : undefined;

  return new Response(countStream(response.body as ReadableStream<Uint8Array>, total, onProgress), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

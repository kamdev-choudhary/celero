import type { Progress } from "../types.js";
import { isBlobBody, isFormDataBody, isStreamBody, toBytes } from "./body.js";

/** Bytes pushed per chunk when streaming an in-memory body. */
const CHUNK_SIZE = 64 * 1024;

/** Measures a body up front, when its size is knowable without buffering. */
export function sizeOf(body: BodyInit | undefined): number | undefined {
  if (body === undefined || body === null) return 0;
  if (isBlobBody(body)) return body.size;
  // FormData is encoded with a generated boundary, and a ReadableStream has no
  // length at all. Both report progress without a total.
  return toBytes(body)?.byteLength;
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

/**
 * True when a body can be turned into a stream more than once.
 *
 * Only an existing stream is single-use. Anything else `transformRequest`
 * may have produced is treated as single-use too, since we cannot know.
 */
export function isReplayableBody(body: BodyInit | undefined): boolean {
  if (body === undefined || body === null) return true;
  return (
    toBytes(body) !== undefined || isBlobBody(body) || isFormDataBody(body)
  );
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
  if (isStreamBody(body)) {
    return { body: countStream(body, undefined, onProgress), total: undefined };
  }

  // FormData has to be encoded before it can be streamed. Letting `Request` do
  // it gives both the multipart stream and the boundary-bearing content type,
  // without reimplementing the encoding.
  if (isFormDataBody(body)) {
    const encoded = new Request("http://localhost", { method: "POST", body });
    const stream = encoded.body;
    if (!stream) return undefined;
    return {
      body: countStream(stream, undefined, onProgress),
      total: undefined,
      contentType: encoded.headers.get("content-type") ?? undefined,
    };
  }

  if (isBlobBody(body)) {
    return {
      body: countStream(body.stream(), body.size, onProgress),
      total: body.size,
    };
  }

  const bytes = toBytes(body);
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

  return new Response(countStream(response.body, total, onProgress), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

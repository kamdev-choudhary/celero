import { CanceledError, HttpError, NetworkError, TimeoutError } from "../errors.js";
import type {
  CeleroResponse,
  FetchLike,
  ResolvedRequest,
  RetryContext,
} from "../types.js";
import { applyRequestTransform, encodeBody } from "./body.js";
import { defaultValidateStatus } from "./config.js";
import { parseResponse } from "./response.js";
import { validateWithSchema } from "./schema.js";
import {
  isReplayableBody,
  sizeOf,
  toCountedBody,
  withDownloadProgress,
} from "./progress.js";
import {
  computeBackoff,
  defaultShouldRetry,
  parseRetryAfter,
  resolveRetryOptions,
  type ResolvedRetryOptions,
} from "./retry.js";
import { createAbortHandle, isAbortError, sleep, type AbortHandle } from "./signal.js";

function isStream(value: unknown): boolean {
  return typeof ReadableStream !== "undefined" && value instanceof ReadableStream;
}

function buildInit(
  request: ResolvedRequest,
  body: BodyInit | undefined,
  signal: AbortSignal | undefined,
): RequestInit {
  const options = request.options;

  const init: RequestInit & Record<string, unknown> = {
    ...options.fetchOptions,
    method: request.method,
    headers: request.headers,
  };

  if (body !== undefined) init.body = body;
  if (signal) init.signal = signal;

  if (options.credentials !== undefined) init.credentials = options.credentials;
  if (options.mode !== undefined) init.mode = options.mode;
  if (options.cache !== undefined) init.cache = options.cache;
  if (options.redirect !== undefined) init.redirect = options.redirect;
  if (options.referrer !== undefined) init.referrer = options.referrer;
  if (options.referrerPolicy !== undefined) init.referrerPolicy = options.referrerPolicy;
  if (options.integrity !== undefined) init.integrity = options.integrity;
  if (options.keepalive !== undefined) init.keepalive = options.keepalive;

  // Streaming uploads are rejected by Node/undici unless `duplex` says so.
  if (options.duplex !== undefined) init.duplex = options.duplex;
  else if (isStream(body)) init.duplex = "half";

  return init;
}

/** Turns a transport-level throw into the right Celero error. */
function classifyDispatchError(
  cause: unknown,
  handle: AbortHandle,
  timeout: number,
  request: ResolvedRequest,
  external: AbortSignal | null | undefined,
): CanceledError | TimeoutError | NetworkError {
  if (handle.timedOut) return new TimeoutError(timeout, request);
  if (external?.aborted || isAbortError(cause)) return new CanceledError(request, cause);
  return new NetworkError(request, cause);
}

function buildResponse<T>(
  data: T,
  response: Response,
  request: ResolvedRequest,
  ok: boolean,
  finalUrl?: string,
): CeleroResponse<T> {
  return {
    data,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    // Wrapping for download progress builds a new Response, which has no url,
    // so the pre-wrap value is threaded through to survive redirects.
    url: finalUrl || response.url || request.url,
    ok,
    cached: false,
    raw: response,
    request,
  };
}

async function shouldRetry(
  context: RetryContext,
  policy: ResolvedRetryOptions,
): Promise<boolean> {
  if (context.attempt >= context.maxAttempts) return false;
  return policy.shouldRetry
    ? await policy.shouldRetry(context)
    : defaultShouldRetry(context, policy);
}

/** Runs the retry hook and waits out the backoff, staying cancelable throughout. */
async function waitBeforeRetry(
  context: RetryContext,
  policy: ResolvedRetryOptions,
  request: ResolvedRequest,
  external: AbortSignal | null | undefined,
): Promise<void> {
  await policy.onRetry?.(context);
  try {
    await sleep(context.delay, external ?? undefined);
  } catch (cause) {
    throw new CanceledError(request, cause);
  }
}

/**
 * Sends a resolved request, applying timeout, retry and response decoding.
 *
 * Interceptors have already run by the time this is called: everything here is
 * transport concerns only.
 */
export async function dispatch<T>(
  request: ResolvedRequest,
  fetchImpl: FetchLike,
  signalOverride?: AbortSignal,
): Promise<CeleroResponse<T>> {
  const options = request.options;
  const policy = resolveRetryOptions(options.retry);
  const timeout = options.timeout ?? 0;
  const responseType = options.responseType ?? "auto";
  // A deduped request is driven by the deduper's shared signal, not the
  // caller's: individual callers detach without killing the shared flight.
  const external = signalOverride ?? options.signal;
  const validateStatus =
    options.validateStatus === null ? () => true : (options.validateStatus ?? defaultValidateStatus);

  const encoded = encodeBody(request.body, request.method);
  if (encoded.contentType && request.headers["content-type"] === undefined) {
    request.headers["content-type"] = encoded.contentType;
  }
  const rawBody = applyRequestTransform(encoded.body, request);

  const onUploadProgress = options.onUploadProgress;
  const trackUpload = onUploadProgress !== undefined && rawBody !== undefined;

  // Counting bytes requires a stream body, and a stream cannot be replayed — so
  // it is rebuilt per attempt whenever the source allows it. That keeps upload
  // progress and retries working together instead of silently trading off.
  const replayable = trackUpload ? isReplayableBody(rawBody) : !isStream(rawBody);
  const maxAttempts = replayable ? policy.attempts + 1 : 1;

  if (trackUpload) {
    const knownSize = sizeOf(rawBody);
    // A stream body drops Content-Length and falls back to chunked encoding.
    // Restoring it keeps servers that require a length (S3 presigned PUTs, for
    // one) working. Browsers forbid setting it, and ignore this.
    if (knownSize !== undefined && request.headers["content-length"] === undefined) {
      request.headers["content-length"] = String(knownSize);
    }
  }

  const bodyFor = (): BodyInit | undefined => {
    if (!trackUpload) return rawBody;
    const counted = toCountedBody(rawBody, onUploadProgress);
    if (!counted) return rawBody;
    if (counted.contentType && request.headers["content-type"] === undefined) {
      request.headers["content-type"] = counted.contentType;
    }
    return counted.body;
  };

  for (let attempt = 1; ; attempt++) {
    request.attempt = attempt;

    // Check before dispatching. A signal aborted while interceptors were still
    // running would otherwise be handed to `fetch` already-aborted, and not
    // every implementation rejects promptly in that case.
    if (external?.aborted) throw new CanceledError(request, external.reason);

    const handle = createAbortHandle(timeout, external);
    const body = bodyFor();
    let response: Response;
    let finalUrl = "";

    try {
      response = await fetchImpl(request.url, buildInit(request, body, handle.signal));
      finalUrl = response.url;
      if (options.onDownloadProgress) {
        response = withDownloadProgress(response, options.onDownloadProgress);
      }
    } catch (cause) {
      handle.dispose();
      const error = classifyDispatchError(cause, handle, timeout, request, external);
      if (error instanceof CanceledError) throw error;

      const context: RetryContext = {
        attempt,
        maxAttempts,
        request,
        error,
        delay: computeBackoff(attempt, policy),
      };
      if (!(await shouldRetry(context, policy))) throw error;

      await waitBeforeRetry(context, policy, request, external);
      continue;
    }

    if (!validateStatus(response.status)) {
      const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
      const context: RetryContext = {
        attempt,
        maxAttempts,
        request,
        response,
        delay: computeBackoff(attempt, policy, retryAfter),
      };

      if (await shouldRetry(context, policy)) {
        handle.dispose();
        // Drain the discarded body so the connection can be reused.
        await response.arrayBuffer().catch(() => undefined);
        await waitBeforeRetry(context, policy, request, external);
        continue;
      }

      // Decode the error body too: APIs put the useful diagnostics in there.
      const data = await parseResponse(response, responseType, request).catch(() => undefined);
      handle.dispose();

      throw new HttpError(
        `Request to ${request.url} failed with status ${response.status} ${response.statusText}`.trim(),
        buildResponse(data, response, request, false, finalUrl),
        request,
      );
    }

    try {
      const parsed = await parseResponse(response, responseType, request);
      const transform = options.transformResponse as
        | ((data: unknown, response: Response) => T | Promise<T>)
        | undefined;
      let data = transform ? await transform(parsed, response) : (parsed as T);

      // Streaming bodies are validated per item as they arrive, not here.
      const streaming = responseType === "sse" || responseType === "ndjson" || responseType === "stream";
      if (options.schema && !streaming) {
        data = (await validateWithSchema(
          options.schema as never,
          data,
          response,
          request,
        )) as T;
      }

      return buildResponse(data, response, request, true, finalUrl);
    } finally {
      handle.dispose();
    }
  }
}

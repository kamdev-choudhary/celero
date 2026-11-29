import { CircuitOpenError } from "../errors.js";
import type {
  BreakerOptions,
  CacheEntry,
  CacheOptions,
  CacheStore,
  CeleroResponse,
  DedupOptions,
  ResolvedRequest,
} from "../types.js";
import {
  DEFAULT_CACHE_METHODS,
  freshnessOf,
  isRevalidatable,
  isUncacheable,
  mustRevalidate,
  parseMaxAge,
  parseStaleWhileRevalidate,
} from "./cache.js";
import { CircuitBreaker, defaultBreakerKey, defaultIsFailure } from "./breaker.js";
import { resolveValidateStatus } from "./config.js";
import { Deduper } from "./dedup.js";
import { DEFAULT_VARY_HEADERS, requestKey } from "./key.js";

/** Stateful machinery shared by a client and every client it extends. */
export interface Runtime {
  deduper: Deduper;
  breaker: CircuitBreaker;
  cacheStore: CacheStore;
  /**
   * Cache keys with a stale-while-revalidate refresh already in flight.
   *
   * Without this every caller that hits the same stale entry starts its own
   * refresh, so a burst of reads produces a burst of writes against a service
   * the cache exists to shield.
   */
  refreshing: Set<string>;
}

/** Sends a request over the network, optionally under a supplied signal. */
export type Sender = (
  request: ResolvedRequest,
  signal?: AbortSignal,
) => Promise<CeleroResponse>;

/* -------------------------------------------------------------------------- */
/* Option resolution                                                           */
/* -------------------------------------------------------------------------- */

interface ResolvedCache extends Required<Omit<CacheOptions, "store" | "key">> {
  store?: CacheStore;
  key?: (request: ResolvedRequest) => string;
}

function resolveCacheOptions(
  value: CacheOptions | number | false | undefined,
): ResolvedCache | undefined {
  if (!value) return undefined;

  const base = {
    ttl: 0,
    staleWhileRevalidate: 0,
    methods: DEFAULT_CACHE_METHODS,
    respectCacheControl: true,
    revalidate: true,
    vary: DEFAULT_VARY_HEADERS,
  };

  return typeof value === "number" ? { ...base, ttl: value } : { ...base, ...value };
}

function resolveDedupOptions(
  value: DedupOptions | boolean | undefined,
): Required<Omit<DedupOptions, "key">> & { key?: DedupOptions["key"] } | undefined {
  if (!value) return undefined;

  const base = { methods: DEFAULT_CACHE_METHODS, vary: DEFAULT_VARY_HEADERS };
  return value === true ? base : { ...base, ...value };
}

export function resolveBreakerOptions(
  value: BreakerOptions | boolean | undefined,
): BreakerOptions | undefined {
  if (!value) return undefined;
  return value === true ? {} : value;
}

/** The cache/dedup identity of a request: a custom `key`, or method + URL + vary. */
function keyFor(
  options: { key?: (request: ResolvedRequest) => string; vary: ReadonlyArray<string> },
  request: ResolvedRequest,
): string {
  return options.key ? options.key(request) : requestKey(request, options.vary);
}

/* -------------------------------------------------------------------------- */
/* Cache entries                                                               */
/* -------------------------------------------------------------------------- */

/** Rebuilds a response from a stored entry. */
function fromEntry(entry: CacheEntry, request: ResolvedRequest): CeleroResponse {
  const headers = new Headers(entry.headers);
  return {
    data: entry.data,
    status: entry.status,
    statusText: entry.statusText,
    headers,
    url: entry.url,
    ok: true,
    cached: true,
    // A synthetic shell: the body was consumed when the entry was stored.
    raw: new Response(null, { status: entry.status, statusText: entry.statusText, headers }),
    request,
  };
}

/** How long a response stays fresh, then usable-while-stale, in ms. */
interface FreshnessWindow {
  ttl: number;
  staleWindow: number;
}

/**
 * Reads a response's freshness from its headers, falling back to the
 * configured policy.
 *
 * Returns `undefined` when the response forbids storage. Shared by first
 * storage and by `304` renewal so the two can never disagree.
 */
function freshnessWindow(
  headers: Headers,
  options: ResolvedCache,
): FreshnessWindow | undefined {
  if (!options.respectCacheControl) {
    return { ttl: options.ttl, staleWindow: options.staleWhileRevalidate };
  }

  const cacheControl = headers.get("cache-control");
  if (isUncacheable(cacheControl)) return undefined;

  return {
    // `no-cache` means "store it, but revalidate before every reuse".
    ttl: mustRevalidate(cacheControl) ? 0 : (parseMaxAge(cacheControl) ?? options.ttl),
    staleWindow: parseStaleWhileRevalidate(cacheControl) ?? options.staleWhileRevalidate,
  };
}

function withWindow(
  entry: Omit<CacheEntry, "storedAt" | "staleAt" | "expiresAt">,
  window: FreshnessWindow,
  now: number,
): CacheEntry {
  return {
    ...entry,
    storedAt: now,
    staleAt: now + window.ttl,
    expiresAt: now + window.ttl + window.staleWindow,
  };
}

/**
 * Decides whether a response is worth storing, and for how long.
 *
 * Returns `undefined` when there is nothing to gain: neither a freshness
 * window nor a validator that could later produce a cheap `304`.
 */
function toEntry(
  response: CeleroResponse,
  options: ResolvedCache,
  now: number,
): CacheEntry | undefined {
  if (!response.ok) return undefined;

  const window = freshnessWindow(response.headers, options);
  if (!window) return undefined;

  const etag = response.headers.get("etag") ?? undefined;
  const lastModified = response.headers.get("last-modified") ?? undefined;

  if (window.ttl <= 0 && window.staleWindow <= 0 && !etag && !lastModified) return undefined;

  return withWindow(
    {
      data: response.data,
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
      url: response.url,
      etag,
      lastModified,
    },
    window,
    now,
  );
}

/**
 * Headers a `304` must not overwrite on the stored response.
 *
 * They describe the empty `304` body, not the representation being reused
 * (RFC 9111 §3.2).
 */
const BODY_HEADERS = new Set(["content-length", "content-encoding", "transfer-encoding"]);

/**
 * Renews a stored entry after the server answered `304 Not Modified`.
 *
 * The `304`'s headers replace the stored ones, as RFC 9111 §4.3.4 requires,
 * so a fresh `Cache-Control: max-age` or a rotated `ETag` takes effect rather
 * than the entry being renewed on the old terms. Returns `undefined` when the
 * new headers forbid storage.
 */
function renewEntry(
  entry: CacheEntry,
  notModified: CeleroResponse,
  options: ResolvedCache,
  now: number,
): CacheEntry | undefined {
  const headers = new Headers(entry.headers);
  notModified.headers.forEach((value, name) => {
    if (!BODY_HEADERS.has(name)) headers.set(name, value);
  });

  const window = freshnessWindow(headers, options);
  if (!window) return undefined;

  return withWindow(
    {
      ...entry,
      headers: [...headers],
      etag: headers.get("etag") ?? undefined,
      lastModified: headers.get("last-modified") ?? undefined,
    },
    window,
    now,
  );
}

/** Adds conditional headers so the server can answer `304 Not Modified`. */
function conditionalRequest(request: ResolvedRequest, entry: CacheEntry): ResolvedRequest {
  const headers = { ...request.headers };
  if (entry.etag) headers["if-none-match"] = entry.etag;
  else if (entry.lastModified) headers["if-modified-since"] = entry.lastModified;

  // 304 is outside the default success range, so it has to be allowed through
  // for the revalidation to be observable rather than thrown.
  const original = resolveValidateStatus(request.options.validateStatus);
  const validateStatus = (status: number) => status === 304 || original(status);

  return {
    ...request,
    headers,
    options: { ...request.options, validateStatus },
  };
}

/* -------------------------------------------------------------------------- */
/* Pipeline stages                                                             */
/* -------------------------------------------------------------------------- */

/** Fails fast while a circuit is open, and records the outcome of each attempt. */
async function withBreaker(
  request: ResolvedRequest,
  runtime: Runtime,
  send: () => Promise<CeleroResponse>,
): Promise<CeleroResponse> {
  const options = resolveBreakerOptions(request.options.breaker);
  if (!options) return send();

  const key = options.key ? options.key(request) : defaultBreakerKey(request);
  runtime.breaker.assertClosed(key, request);

  const isFailure = options.isFailure ?? defaultIsFailure;
  try {
    const response = await send();
    runtime.breaker.recordSuccess(key);
    return response;
  } catch (error) {
    // A circuit that is already open must not count its own rejection.
    if (!(error instanceof CircuitOpenError) && isFailure(error)) {
      runtime.breaker.recordFailure(key);
    }
    throw error;
  }
}

/** Coalesces identical in-flight requests. */
function withDedup(
  request: ResolvedRequest,
  runtime: Runtime,
  send: Sender,
): Promise<CeleroResponse> {
  const options = resolveDedupOptions(request.options.dedup);
  if (!options || !options.methods.includes(request.method)) return send(request);

  const key = keyFor(options, request);
  return runtime.deduper.run(key, request, request.options.signal, (signal) =>
    send(request, signal),
  );
}

/**
 * Serves from cache when possible, and keeps the cache up to date.
 *
 * Fresh entries return immediately. Stale entries return immediately *and*
 * refresh in the background. Expired entries with a validator are revalidated
 * conditionally, so an unchanged resource costs a `304` instead of a body.
 */
async function withCache(
  request: ResolvedRequest,
  runtime: Runtime,
  toNetwork: (request: ResolvedRequest) => Promise<CeleroResponse>,
): Promise<CeleroResponse> {
  const options = resolveCacheOptions(request.options.responseCache);
  if (!options || !options.methods.includes(request.method)) return toNetwork(request);

  const store = options.store ?? runtime.cacheStore;
  const key = keyFor(options, request);

  const entry = await store.get(key);
  const now = Date.now();

  if (entry) {
    const freshness = freshnessOf(entry, now);

    if (freshness === "fresh") return fromEntry(entry, request);

    if (freshness === "stale") {
      // Serve now, refresh behind the caller's back. A failed refresh must not
      // surface as a rejection on a request that already succeeded, and only
      // one refresh runs per key however many callers hit the stale entry.
      if (!runtime.refreshing.has(key)) {
        runtime.refreshing.add(key);
        void (async () => {
          try {
            const response = await toNetwork(request);
            const refreshed = toEntry(response, options, Date.now());
            if (refreshed) await store.set(key, refreshed);
          } finally {
            runtime.refreshing.delete(key);
          }
        })().catch(() => undefined);
      }

      return fromEntry(entry, request);
    }

    if (options.revalidate && isRevalidatable(entry)) {
      const response = await toNetwork(conditionalRequest(request, entry));

      if (response.status === 304) {
        const renewed = renewEntry(entry, response, options, Date.now());
        if (renewed) await store.set(key, renewed);
        else await store.delete(key);
        // The body is still the one we hold, whatever the new headers say
        // about storing it from here on.
        return fromEntry(renewed ?? entry, request);
      }

      const stored = toEntry(response, options, Date.now());
      if (stored) await store.set(key, stored);
      else await store.delete(key);
      return response;
    }
  }

  const response = await toNetwork(request);
  const stored = toEntry(response, options, Date.now());
  if (stored) await store.set(key, stored);
  return response;
}

/**
 * Composes the transport stages around a dispatcher.
 *
 * Order matters: a cache hit skips everything below it, dedup joins callers
 * before a request exists, and the breaker sees only real network attempts.
 */
export function runPipeline(
  request: ResolvedRequest,
  runtime: Runtime,
  dispatch: Sender,
): Promise<CeleroResponse> {
  const toNetwork = (req: ResolvedRequest): Promise<CeleroResponse> =>
    withDedup(req, runtime, (target, signal) =>
      withBreaker(target, runtime, () => dispatch(target, signal)),
    );

  return withCache(request, runtime, toNetwork);
}

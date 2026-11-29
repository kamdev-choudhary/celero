import { ConfigError } from "./errors.js";
import { InterceptorRegistry } from "./interceptors.js";
import { CircuitBreaker } from "./core/breaker.js";
import { MemoryCacheStore } from "./core/cache.js";
import { mergeOptions } from "./core/config.js";
import { Deduper } from "./core/dedup.js";
import { dispatch } from "./core/dispatch.js";
import { mergeHeaders } from "./core/headers.js";
import {
  resolveBreakerOptions,
  runPipeline,
  type Runtime,
} from "./core/pipeline.js";
import { validateWithSchema } from "./core/schema.js";
import { applyPathParams, buildURL } from "./core/url.js";
import type {
  CacheController,
  CacheStore,
  CeleroClient,
  CeleroResponse,
  CircuitBreakerController,
  CircuitState,
  ClientOptions,
  FetchLike,
  RequestOptions,
  ResolvedRequest,
  ServerSentEvent,
  StandardSchemaV1,
  StreamResponse,
} from "./types.js";

/**
 * Resolves the `fetch` to dispatch with.
 *
 * Looked up per request rather than captured at construction so that test
 * doubles installed on `globalThis` after the client exists still take effect.
 */
function resolveFetch(explicit: FetchLike | undefined): FetchLike {
  if (explicit) return explicit;

  const globalFetch = globalThis.fetch;
  if (typeof globalFetch !== "function") {
    throw new ConfigError(
      "No fetch implementation found. Pass `fetch` to createClient() or run on a runtime with global fetch (Node 18+).",
    );
  }

  return globalFetch.bind(globalThis);
}

/** Merges client and request options into the normalized shape the pipeline uses. */
function resolveRequest(
  defaults: ClientOptions,
  url: string,
  options: RequestOptions,
): ResolvedRequest {
  const merged = mergeOptions(defaults, options);
  const method = (merged.method ?? "GET").toUpperCase();
  const path = applyPathParams(url, merged.pathParams);

  return {
    method,
    url: buildURL(
      merged.baseURL,
      path,
      defaults.params,
      options.params,
      merged.arrayFormat,
    ),
    headers: mergeHeaders(merged.headers),
    body: merged.body,
    options: merged,
    meta: merged.meta ?? {},
    attempt: 1,
  };
}

/** Threads a value through a chain of interceptor handlers, promise-chain style. */
function chain<V>(
  initial: Promise<V>,
  handlers: Array<{
    onFulfilled?: (value: V) => V | Promise<V>;
    onRejected?: (error: unknown) => unknown;
  }>,
): Promise<V> {
  let promise = initial;
  for (const handler of handlers) {
    promise = promise.then(
      handler.onFulfilled,
      handler.onRejected as ((error: unknown) => V | Promise<V>) | undefined,
    );
  }
  return promise;
}

/** Validates every item of a stream, so a bad element fails where it arrives. */
async function* validateEach<T>(
  source: AsyncIterable<unknown>,
  schema: StandardSchemaV1<unknown, T>,
  response: Response,
  request: ResolvedRequest,
): AsyncGenerator<T, void, unknown> {
  for await (const item of source) {
    yield await validateWithSchema(schema, item, response, request);
  }
}

function build(
  defaults: ClientOptions,
  requestInterceptors: InterceptorRegistry<ResolvedRequest>,
  responseInterceptors: InterceptorRegistry<CeleroResponse>,
  runtime: Runtime,
): CeleroClient {
  async function request<T>(
    url: string,
    options: RequestOptions<T> = {},
  ): Promise<CeleroResponse<T>> {
    const fetchImpl = resolveFetch(defaults.fetch);

    // Request interceptors run in registration order, so the first one
    // registered is the first to see the request.
    const resolved = await chain(
      Promise.resolve(resolveRequest(defaults, url, options as RequestOptions)),
      requestInterceptors.list(),
    );

    const send = runPipeline(resolved, runtime, (target, signal) =>
      dispatch(target, fetchImpl, signal),
    );

    return (await chain(
      send,
      responseInterceptors.list(),
    )) as CeleroResponse<T>;
  }

  const withMethod =
    (method: string) =>
    <T>(url: string, options: RequestOptions<T> = {}) =>
      request<T>(url, { ...options, method });

  const withBody =
    (method: string) =>
    <T>(url: string, body?: unknown, options: RequestOptions<T> = {}) =>
      request<T>(url, { ...options, method, body });

  /**
   * Streams are never cached or deduplicated: a `ReadableStream` has exactly
   * one consumer, so sharing one between callers would starve all but the first.
   */
  async function streamRequest<T>(
    url: string,
    options: RequestOptions,
    responseType: "sse" | "ndjson",
  ): Promise<StreamResponse<T>> {
    const response = await request<AsyncIterable<T>>(url, {
      ...(options as RequestOptions<AsyncIterable<T>>),
      responseType,
      responseCache: false,
      dedup: false,
    });
    return response as StreamResponse<T>;
  }

  /** Matches cache keys (`[method, url, vary]` JSON) against a URL target. */
  const urlMatcher = (target: string | { url: string; method?: string }) => {
    const { url: path, method: wanted } = typeof target === "string" ? { url: target } : target;
    const url = buildURL(defaults.baseURL, path, undefined, undefined);
    const upper = wanted?.toUpperCase();
    return (key: string): boolean => {
      // Entries stored under a custom `key` need not be JSON; they simply
      // cannot match by URL, and must not abort the rest of the sweep.
      let parsed: unknown;
      try {
        parsed = JSON.parse(key);
      } catch {
        return false;
      }
      if (!Array.isArray(parsed)) return false;
      const [method, keyUrl] = parsed as [unknown, unknown];
      return keyUrl === url && (upper === undefined || method === upper);
    };
  };

  const cache: CacheController = {
    async invalidate(target) {
      const store: CacheStore = runtime.cacheStore;
      const keys = await store.keys?.();
      if (!keys) {
        throw new ConfigError(
          "The configured cache store does not implement keys(), so entries cannot be invalidated by URL. Pass a predicate-free store or call clear().",
        );
      }

      const matches = typeof target === "function" ? target : urlMatcher(target);
      for (const key of keys) {
        if (matches(key)) await store.delete(key);
      }
    },
    async clear() {
      await runtime.cacheStore.clear();
    },
  };

  const breaker: CircuitBreakerController = {
    stateOf(target: string): CircuitState {
      let key = target;
      try {
        key = new URL(target, defaults.baseURL).origin;
      } catch {
        // Not a URL — treat it as an explicit circuit key.
      }
      return runtime.breaker.stateOf(key);
    },
    reset() {
      runtime.breaker.reset();
    },
  };

  const client = {
    defaults,
    interceptors: {
      request: requestInterceptors,
      response: responseInterceptors,
    },
    request,
    get: withMethod("GET"),
    delete: withMethod("DELETE"),
    head: withMethod("HEAD"),
    options: withMethod("OPTIONS"),
    post: withBody("POST"),
    put: withBody("PUT"),
    patch: withBody("PATCH"),
    sse: (url: string, options: RequestOptions = {}) =>
      streamRequest<ServerSentEvent>(url, options, "sse"),
    ndjson: async (url: string, options: RequestOptions = {}) => {
      const response = await streamRequest<unknown>(url, options, "ndjson");
      const schema = options.schema;
      if (!schema) return response;

      return {
        ...response,
        data: validateEach(
          response.data,
          schema,
          response.raw,
          response.request,
        ),
      };
    },
    cache,
    breaker,
    extend(overrides: ClientOptions = {}): CeleroClient {
      // Interceptors are copied, not shared: a child never mutates its parent.
      // The runtime *is* shared, so cache entries and circuit state are global.
      return build(
        mergeOptions(defaults, overrides),
        requestInterceptors.fork(),
        responseInterceptors.fork(),
        runtime,
      );
    },
  };

  return client as CeleroClient;
}

/**
 * Creates an HTTP client.
 *
 * Options given here become defaults for every request the client makes, and
 * any of them can be overridden per call.
 *
 * @example
 * ```ts
 * const api = createClient({
 *   baseURL: "https://api.example.com",
 *   timeout: 10_000,
 *   retry: { attempts: 3 },
 * });
 *
 * const { data } = await api.get<User>("/users/123");
 * ```
 */
export function createClient(options: ClientOptions = {}): CeleroClient {
  const defaults = mergeOptions({}, options);
  const breakerOptions = resolveBreakerOptions(defaults.breaker) ?? {};
  const cacheOptions =
    typeof defaults.responseCache === "object"
      ? defaults.responseCache
      : undefined;

  const runtime: Runtime = {
    deduper: new Deduper(),
    breaker: new CircuitBreaker(breakerOptions),
    cacheStore: cacheOptions?.store ?? new MemoryCacheStore(),
    refreshing: new Set<string>(),
  };

  return build(
    defaults,
    new InterceptorRegistry<ResolvedRequest>(),
    new InterceptorRegistry<CeleroResponse>(),
    runtime,
  );
}

/**
 * A ready-made client with no defaults, for one-off calls.
 *
 * Prefer {@link createClient} anywhere you send more than a couple of requests:
 * shared defaults and interceptors are the point of the library.
 */
export const celero: CeleroClient = createClient();

import { ConfigError } from "./errors.js";
import { InterceptorRegistry } from "./interceptors.js";
import { mergeOptions } from "./core/config.js";
import { dispatch } from "./core/dispatch.js";
import { mergeHeaders } from "./core/headers.js";
import { buildURL } from "./core/url.js";
import type {
  ClientOptions,
  FetchFlowClient,
  FetchFlowResponse,
  FetchLike,
  RequestOptions,
  ResolvedRequest,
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

  return globalFetch.bind(globalThis) as FetchLike;
}

/** Merges client and request options into the normalized shape the pipeline uses. */
function resolveRequest(
  defaults: ClientOptions,
  url: string,
  options: RequestOptions,
): ResolvedRequest {
  const merged = mergeOptions(defaults, options);
  const method = (merged.method ?? "GET").toUpperCase();

  return {
    method,
    url: buildURL(
      merged.baseURL,
      url,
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
      handler.onFulfilled as ((value: V) => V | Promise<V>) | undefined,
      handler.onRejected as ((error: unknown) => V | Promise<V>) | undefined,
    );
  }
  return promise;
}

function build(
  defaults: ClientOptions,
  requestInterceptors: InterceptorRegistry<ResolvedRequest>,
  responseInterceptors: InterceptorRegistry<FetchFlowResponse>,
): FetchFlowClient {
  async function request<T>(
    url: string,
    options: RequestOptions<T> = {},
  ): Promise<FetchFlowResponse<T>> {
    const fetchImpl = resolveFetch(defaults.fetch);

    // Request interceptors run in registration order, so the first one
    // registered is the first to see the request.
    const resolved = await chain(
      Promise.resolve(resolveRequest(defaults, url, options as RequestOptions)),
      requestInterceptors.list(),
    );

    const send = dispatch<T>(resolved, fetchImpl) as Promise<FetchFlowResponse>;

    return (await chain(
      send,
      responseInterceptors.list(),
    )) as FetchFlowResponse<T>;
  }

  const withMethod =
    (method: string) =>
    <T>(url: string, options: RequestOptions<T> = {}) =>
      request<T>(url, { ...options, method });

  const withBody =
    (method: string) =>
    <T>(url: string, body?: unknown, options: RequestOptions<T> = {}) =>
      request<T>(url, { ...options, method, body });

  return {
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
    extend(overrides: ClientOptions = {}): FetchFlowClient {
      // Interceptors are copied, not shared: a child never mutates its parent.
      return build(
        mergeOptions(defaults, overrides),
        requestInterceptors.fork(),
        responseInterceptors.fork(),
      );
    },
  };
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
export function createClient(options: ClientOptions = {}): FetchFlowClient {
  return build(
    mergeOptions({}, options),
    new InterceptorRegistry<ResolvedRequest>(),
    new InterceptorRegistry<FetchFlowResponse>(),
  );
}

/**
 * A ready-made client with no defaults, for one-off calls.
 *
 * Prefer {@link createClient} anywhere you send more than a couple of requests:
 * shared defaults and interceptors are the point of the library.
 */
export const fetchFlow: FetchFlowClient = createClient();

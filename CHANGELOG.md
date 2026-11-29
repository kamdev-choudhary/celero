# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`useSuspenseQuery`** in `celero/react`. Suspends until data is
  available, so `data` is typed `TData` rather than `TData | undefined`, and
  throws a failed first load to the nearest error boundary. A failed
  background refetch keeps the last good data instead of tearing the tree
  down. `staleTime` is clamped to at least one second, so mounting after the
  suspended fetch does not immediately fetch again; a longer value from the
  call or from client defaults is kept. While offline it stays suspended until
  reconnect instead of re-rendering in a loop. Works on React 18 and 19.
- **`networkMode: "offlineFirst"`** now behaves as documented in other query
  libraries; previously it was accepted but acted like `"always"`. The first
  attempt is always made, since a service worker or HTTP cache may answer it,
  and if it fails while offline the remaining retries pause until the network
  returns (`fetchStatus: "paused"`, or `isPaused` on a mutation) and then
  resume by themselves.
- `queryClient.defaultQueryOptions(options)` returns the options a query would
  actually run with, client and key-prefix defaults applied.
- `waitForOnline(signal?)` resolves once the network is reachable, and is
  cancelable. `withRetry` takes an optional `{ networkMode, onPause,
  onContinue }` argument to pause retries while offline.

- **`celero/query`** — a framework-agnostic data layer, shipped as a separate
  entry point so the core bundle is unaffected. Covers request caching,
  deduplication, stale-while-revalidate, background refetch (on mount, focus,
  reconnect and interval), invalidation by prefix/exact/predicate, optimistic
  updates with exact rollback, mutation management, pagination, infinite
  queries with bidirectional paging and `maxPages`, prefetching, offline
  persistence, cross-tab synchronization over `BroadcastChannel`, cancellation
  and reference-counted garbage collection.

- **Default export**, so the package can be used without any setup the way
  axios is: `import celero from "celero"; await celero.get(url)`. It is the
  same instance as the named `celero` export.
- **Upload progress** (`onUploadProgress`). The Fetch standard has no upload
  progress event, so the body is sent as a `ReadableStream` and bytes are
  counted as the transport pulls them. `Content-Length` is preserved when the
  size is known, and the body is rebuilt per attempt so `retry` keeps working.
  Supported on Node, Deno, Bun, Workers and Chromium over HTTP/2; not on Safari
  or Firefox.
- **Download progress** (`onDownloadProgress`), supported on every runtime.
- `Progress` type, plus `sizeOf`, `countStream` and `withDownloadProgress`
  exports.

### Changed

- **`celero/react`** — React bindings: `useQuery`, `useMutation`,
  `useInfiniteQuery`, `useQueryClient`, `useIsFetching`, `useIsMutating` and
  `QueryClientProvider`. Built on `useSyncExternalStore`, so they are correct
  under concurrent rendering. No provider is required; hooks fall back to the
  shared client. React is an optional peer dependency and the entry point is
  separate, so it costs nothing unless imported.
- **A shared `queryClient`**, so a cache no longer has to be constructed in
  every file. `configureQueryClient()` sets its defaults once at startup and
  mutates the existing instance, so modules that already imported it see the
  change. Construct a `QueryClient` directly when you need isolation.
- **`queryOptions()` / `infiniteQueryOptions()` / `mutationOptions()`** —
  identity helpers that keep a key and its fetcher defined together and fully
  inferred, reusable across `fetchQuery`, `observe` and `invalidateQueries`.
- **Structural sharing**, on by default. A refetch returning identical data
  keeps its previous object references, so `===` checks and memoized components
  survive it. Disable with `structuralSharing: false`.
- **Offline support.** `networkMode` (`"online"` by default) pauses queries
  rather than failing them while offline, queues mutations instead of sending
  them, and `resumePausedMutations()` replays the queue.
- **Batched notifications.** A burst of cache writes produces one notification
  pass; `notifyManager.setScheduler` lets a framework binding supply its own.
- **Cache API parity**: `getQueryState`, `getQueriesData`, `setQueriesData`,
  `resetQueries`, `isFetching`, `isMutating`, `setDefaultOptions`,
  `getDefaultOptions`, `setQueryDefaults` / `getQueryDefaults` (longest prefix
  wins), and `subscribe()` for cache events — the hook devtools sit on.
- **`celero/query` uses the ecosystem's names.** `key` → `queryKey`,
  `fn` → `queryFn`, mutations take `mutationFn`, and filters/predicates use
  `queryKey`. Anyone who has used a query library can read it without a
  translation step.
- **Infinite queries bind their options.** `qc.infiniteQuery(options)` returns
  a handle with `fetch()`, `fetchNextPage()`, `fetchPreviousPage()`,
  `refetch()`, `subscribe()` and live `data` / `pages` / `hasNextPage`
  properties. Previously every call re-took the whole options object, which was
  verbose and easy to get subtly out of sync.
- **Query state carries the standard flags** — `isPending`, `isSuccess`,
  `isError` alongside the existing `isLoading`, `isFetching`, `isRefetching`,
  `isStale` and `isPlaceholder` — so callers never derive them from `status`.
- Removed duplicated retry logic. `shouldRetry`, `retryDelay` and the retry
  loop existed three times over; they now live once in `celero/query`'s
  `withRetry`, and `sleep` is shared with the core rather than reimplemented.
  Timer `unref` boilerplate is a single helper.
- **`fetchQuery`, `ensureQueryData`, `refetchQuery` and `refetch` now return
  `TData | undefined`.** An offline fetch is paused rather than sent and
  resolves with whatever is cached, which may be nothing — the previous
  signature cast that `undefined` to `TData`. Type-level change only; the
  runtime behaviour is what it always was.
- `TIMEOUT_REASON` is exported from the package root. It was already the abort
  reason Celero attaches to its own timeouts, but there was no way to import it
  and tell that apart from a caller's abort.
- Deduplicated `isPlainObject`, which existed in both the URL builder and the
  structural-sharing helper. Dropped a dead `defaultBreakerKey` re-export from
  `client.ts` (it is exported from the package root, unchanged) and unexported
  two cache/dedup option resolvers that were only ever used in their own
  module.
- **Linting is wired up** (`npm run lint`), using `oxlint --type-aware`. Two
  `eslint-disable-next-line` comments had been sitting in `src/react` with no
  linter installed to honour them. The first run found a ref written during
  render in `useMutation`, a ref read during render in `useQuery` (now a
  `useState` initializer, matching `useMutation`), a non-simple dependency
  expression in `useStatus`, a needless escape in the JSON content-type regex,
  a `BroadcastChannel.onmessage` assignment that clobbers other handlers
  (now `addEventListener`), a dozen redundant type assertions, and a latent
  bug in a test helper that spread a `HeadersInit` — which may be an array or
  `Headers` — into an object literal. Rules that are wrong for this project
  are disabled in `.oxlintrc.json` with the reason recorded inline, including
  `no-array-sort`, whose `toSorted()` advice would break the declared Node 18
  floor.
- CI and the release workflow now run `lint` and `check:package` (`publint
  --strict` and `attw --pack`) alongside the existing typecheck, test and
  build steps. Both were already available as scripts but neither gated
  anything.
- Coverage no longer counts type-only and barrel modules, which have no
  runtime behaviour to exercise.

- **Development uses pnpm.** `pnpm-lock.yaml` replaces `package-lock.json`
  (converted with `pnpm import`, so every dependency kept its resolved
  version), `packageManager` pins pnpm 12.18.0, and CI and the release
  workflow install with `pnpm install --frozen-lockfile`. Consumers are
  unaffected: the published package is the same, installable with any client.
- **Internal deduplication.** Body classification (`Blob` / `FormData` /
  stream guards and byte extraction) lives in one place instead of being
  re-implemented across encoding, upload progress and retry; the two retry
  branches in `dispatch` share one context builder; cache freshness is computed
  by a single function for both first storage and `304` renewal;
  `validateStatus` defaulting is resolved once. In `celero/query`, a single
  `createQueryState` replaces three hand-written copies of the initial state,
  a shared `Listeners` helper replaces six ad-hoc listener sets, queries and
  mutations share one offline check, and `fetchNextPage` / `fetchPreviousPage`
  share one implementation. The React hooks share one `useStore` wrapper
  around `useSyncExternalStore`. No public API changed.
- `fetchQuery` and `refetchQuery` no longer merge defaults twice per call, and
  `getQueryDefaults` no longer re-parses every registered prefix on each
  lookup.
- `setQueriesData` now broadcasts to other tabs, like `setQueryData` already
  did.
- `useMutation`'s `mutate` / `mutateAsync` / `cancel` / `reset` and
  `useInfiniteQuery`'s `fetchNextPage` / `fetchPreviousPage` / `refetch` keep
  the same identity across renders, so they are safe in dependency arrays and
  as props to memoized children.

### Deprecated

- `isFocused()` and `isOnline()` from `celero/query`. Read `focusManager.value`
  and `onlineManager.value` instead — the same values under one name, and the
  managers are what you need anyway to subscribe or to override the flag in a
  test. The functions still work.

### Fixed

- **`"online"` queries and mutations burned their retry budget when the
  connection dropped mid-flight.** A retry that comes due while offline now
  waits for the network, as the mode's documentation already promised.
- **Canceling a paused query left it `fetchStatus: "paused"`** forever; it now
  returns to `"idle"`.
- **`useQuery` dropped client and key-prefix defaults after its first
  re-render.** The hook re-applies the caller's options after every commit,
  and `QueryObserver.setOptions` stored them as-is, so defaults such as
  `staleTime` from `configureQueryClient` or `setQueryDefaults` silently
  stopped applying. The observer now layers defaults under every
  `setOptions` call.
- **A `304 Not Modified` renewed the cache entry on the old terms.** The
  `304`'s headers are now merged into the stored response (RFC 9111 §4.3.4),
  so a new `Cache-Control: max-age`, a rotated `ETag`, or a `no-store` on the
  revalidation response takes effect. Freshness is now read from the merged
  headers rather than from the configured `ttl` alone, which matches how the
  entry was first stored.
- **`cache.invalidate(url)` threw on stores holding custom-key entries.**
  Keys produced by a custom `responseCache.key` need not be JSON; they are now
  skipped instead of aborting the sweep with a `SyntaxError`.

- **Stale-while-revalidate started one background refresh per caller.** Every
  request that hit a stale entry kicked off its own revalidation, so a burst of
  four concurrent reads produced four writes against the service the cache
  exists to shield. Refreshes are now coalesced per cache key.
- **`resumePausedMutations()` hung forever when still offline.** `resume()`
  re-entered the connectivity check, queued a second set of settlers and
  awaited a promise that could never settle — stranding both its own caller and
  the original one. Resuming now runs the mutation unconditionally, which is
  what an explicit replay means.
- **`QueryClient.destroy()` leaked mutations, key defaults and listeners.** It
  released the query cache but nothing else, so a per-request server client
  accumulated every mutation it had ever created. `clear()` is unchanged and
  still only empties the cache.
- A response wrapped for download progress lost `response.url`, which would
  have reported the pre-redirect URL. The final URL is now threaded through.
- Cancelling a query or mutation before its function started would hang
  forever: the already-aborted signal meant an `abort` listener registered
  inside the function never fired. `withRetry` now checks before running.
- **Invalidating a query mid-flight returned pre-invalidation data.**
  `invalidateQueries` joined the request already running — which, after a
  mutation, is a read that started before the write landed — and cached that
  stale result as fresh. Invalidation and `refetchQueries` now supersede
  in-flight requests.
- **A disabled query still refetched** on window focus, reconnect and interval;
  `enabled` only gated the initial fetch.
- **Flipping `enabled` from false to true never fetched**, breaking the
  dependent-query pattern where a query waits on another value.
- **A cancelled-then-restarted fetch could strand the new request.** The old
  attempt's cleanup cleared the in-flight promise unconditionally, so the next
  caller opened a third request instead of joining the second.
- **A mutation paused offline never settled.** Its promise was returned with no
  settlers kept, so the original caller hung forever even after
  `resumePausedMutations()` replayed it.
- **`refetchQueries()` errored prefilled cache entries.** Slots created by
  `setQueryData` or `hydrate` have no real fetcher, and were retried three
  times with exponential backoff before failing. They are now skipped.
- A transport cache test compared a 5ms TTL against a 5ms wait, which is a
  boundary race rather than a real assertion; margins widened.
- `useIsMutating` never updated. It subscribed to the query cache channel, but
  mutations are not cache entries and emit no events there. Added a separate
  mutation channel (`subscribeMutations`).
- Every `useMutation` mount registered a mutation the client never released,
  growing `isMutating()`'s scan set for the client's lifetime. The hook now
  disposes on unmount; `mutationCount` exposes the tally so leaks are testable.
- `useInfiniteQuery` ignored a changed `queryKey` — the handle binds its
  options at creation, so the hook kept paging the resource it started with.
- `useQuery` only re-applied options when the key, `enabled` or `staleTime`
  changed, so a changed `select`, `refetchInterval` or anything else was
  dropped. Options are now applied after every commit, made safe by the
  observer notifying only on a real change — which also stops a `select`
  returning a fresh array each call from looping.
- `MutationState` had `isPending` but no `isIdle`, `isSuccess` or `isError`,
  so `const { isError } = useMutation(...)` silently read `undefined`.
- `QueryObserver` rebuilt its state object on every read and fetched from its
  constructor. Both are incompatible with `useSyncExternalStore`: the first
  makes React loop forever, the second double-fetches under StrictMode. The
  observer now caches its snapshot and stays inert until subscribed.
- Cache-event listeners subscribed as query *observers*, so `observerCount`
  never reached zero — garbage collection stopped and every query looked
  active, making `invalidateQueries` refetch data nothing was displaying.
  Internal listeners use a separate channel that does not affect lifetime.
- Subpath type resolution failed under TypeScript's legacy
  `moduleResolution: "node"`; added `typesVersions`.
- Infinite queries used `undefined` as the "no more pages" sentinel, so
  `initialPageParam: undefined` — the normal shape for a cursor API's first
  request — looked like the end of the list. A distinct symbol is used now.

## [0.2.0] - 2026-09-21

### Added

- **Circuit breaker** (`breaker`). Fails fast once an origin has failed enough
  times consecutively, then probes before closing. Circuits are keyed by origin
  and shared across `extend()`. `4xx` does not count as a failure. Throws the
  new `CircuitOpenError` without touching the network.
- **Response cache** (`responseCache`). TTL freshness, stale-while-revalidate,
  `ETag`/`Last-Modified` conditional revalidation with `304` handling, and
  `Cache-Control` support including `no-store` and `no-cache`. Pluggable
  `CacheStore` (sync or async) with an in-memory LRU default, plus
  `client.cache.invalidate()` and `client.cache.clear()`.
- **Request deduplication** (`dedup`). Coalesces identical in-flight requests
  into one call, with reference-counted cancellation so one caller aborting
  never cancels another's request.
- **SSE and NDJSON streaming**. `client.sse()` and `client.ndjson()` return
  async iterables, and `responseType` accepts `"sse"` and `"ndjson"`. The SSE
  parser follows the WHATWG rules and handles events split across network
  chunks and multi-byte characters split mid-rune.
- **Schema validation** (`schema`). Accepts any Standard Schema implementation
  (Zod, Valibot, ArkType), validates the body and infers the response type. No
  runtime or type dependency is added. NDJSON items are validated as they
  arrive.
- **Nested query parameters**. Objects encode with bracket notation
  (`filter[status]=open`), at any depth, with a cycle guard.
- **Path parameters** (`pathParams`). `:name` placeholders, percent-encoded on
  substitution; a missing value throws `ConfigError`.
- `CeleroResponse.cached` reports whether a response came from the cache.
- Exposed building blocks: `MemoryCacheStore`, `CircuitBreaker`, `Deduper`,
  `parseSSE`, `parseNDJSON`, `requestKey`, `applyPathParams`, `parseMaxAge`,
  `parseStaleWhileRevalidate`, `defaultBreakerKey`, `defaultIsFailure`.

### Fixed

- The public client interface was exported as `celeroClient` instead of
  `CeleroClient`. It compiled, but the name was wrong for a published API.

### Notes

- Streams are never cached, deduplicated or retried: a `ReadableStream` has one
  consumer and cannot be replayed.
- Cache and dedup keys include `Authorization` by default, so two users sharing
  a client never share a response.
- Caching is transport-level. It is not a replacement for TanStack Query or
  SWR, which provide hooks, focus refetching and cross-component invalidation.

## [0.1.0] - 2026-09-21

Initial release.

### Added

- `createClient(options)` with per-request overrides for every option, plus a
  ready-made `celero` client for one-off calls.
- Method helpers: `get`, `post`, `put`, `patch`, `delete`, `head`, `options`,
  and `request` for non-standard methods.
- `baseURL` resolution, with absolute and protocol-relative URLs bypassing it.
- Automatic JSON encoding and decoding. `FormData`, `URLSearchParams`, `Blob`,
  `ArrayBuffer`, typed arrays, streams and strings pass through untouched.
- Query parameters via `params`, with four array encodings (`repeat`,
  `brackets`, `indices`, `comma`). Nullish values are omitted; `Date` becomes
  ISO.
- Case-insensitive header merging across client and request layers, where a
  `null` value deletes an inherited header.
- Typed error hierarchy — `HttpError`, `TimeoutError`, `NetworkError`,
  `CanceledError`, `ParseError`, `ConfigError` — all extending `CeleroError`,
  each with a stable `code` and a `toJSON()` for structured logging. `HttpError`
  carries the parsed error body.
- Type guards: `isCeleroError`, `isHttpError`, `isTimeoutError`,
  `isNetworkError`, `isCanceledError`, `isParseError`.
- `timeout` composed with a caller-supplied `AbortSignal`, producing distinct
  `TimeoutError` and `CanceledError` outcomes.
- Retries with exponential backoff and full jitter, restricted to idempotent
  methods by default, honouring `Retry-After`, with `shouldRetry` and `onRetry`
  hooks. Off by default.
- Request and response interceptors running in registration order, with
  `use`/`eject`/`clear` and error-recovery support.
- `client.extend()` for child clients that inherit defaults and a copy of the
  current interceptors.
- `responseType` with content-type sniffing by default, plus `json`, `text`,
  `blob`, `arrayBuffer`, `formData` and `stream`.
- `transformRequest` and `transformResponse` hooks.
- Injectable `fetch`, resolved per request so test doubles installed after
  client creation still apply.
- `meta` for arbitrary per-request data carried through the pipeline.
- `fetchOptions` passthrough for runtime extensions such as Cloudflare's `cf`.

[0.2.0]: https://github.com/kamdev-choudhary/celero/releases/tag/v0.2.0
[0.1.0]: https://github.com/kamdev-choudhary/celero/releases/tag/v0.1.0

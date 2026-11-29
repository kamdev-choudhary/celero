import { ConfigError } from "../errors.js";
import {
  NO_MORE_PAGES,
  hasNextPage,
  hasPreviousPage,
  infiniteQueryFn,
  nextPageParam,
  previousPageParam,
} from "./infinite.js";
import { hashKey, matchesPrefix, type QueryKey } from "./keys.js";
import { Listeners, notifyManager } from "./notify.js";
import { Mutation } from "./mutation.js";
import {
  QueryObserver,
  type ObserverState,
  type QueryObserverHandle,
} from "./observer.js";
import { Query, createQueryState } from "./query.js";
import type {
  InfiniteData,
  InfiniteQueryOptions,
  MutationOptions,
  MutationState,
  PersistedCache,
  QueryCacheEvent,
  QueryFilters,
  QueryOptions,
  QueryPersister,
  QueryState,
} from "./types.js";

/** Defaults applied to every query and mutation on a client. */
export interface QueryClientOptions {
  queries?: Partial<Omit<QueryOptions, "key" | "fn">>;
  mutations?: Partial<Omit<MutationOptions, "fn">>;
  /** Persists the cache across reloads. */
  persister?: QueryPersister;
  /**
   * Synchronizes cache writes between browser tabs over `BroadcastChannel`.
   * Pass a channel name, or `true` for the default.
   */
  broadcast?: string | boolean;
}

const CACHE_VERSION = 1;

const EMPTY_PAGES = { pages: [], pageParams: [] };

/** What an infinite handle reports before its first page has loaded. */
const EMPTY_STATE: QueryState = createQueryState();

type CrossTabMessage =
  | { type: "set"; key: QueryKey; data: unknown; updatedAt: number }
  | { type: "invalidate"; filters?: QueryKey };

/**
 * A paginated resource with its options already bound.
 *
 * `fetchNextPage()` and friends take no arguments: the handle remembers how to
 * page, so call sites stay short and cannot drift out of sync with each other.
 */
export interface InfiniteQueryHandle<TData = unknown, TPageParam = unknown> {
  /** All loaded pages, or `undefined` before the first fetch. */
  readonly data: InfiniteData<TData, TPageParam> | undefined;
  /** Loaded pages, or an empty array. */
  readonly pages: TData[];
  readonly hasNextPage: boolean;
  readonly hasPreviousPage: boolean;
  readonly isFetching: boolean;
  /** Full query state for this resource. */
  getState(): QueryState<InfiniteData<TData, TPageParam>>;
  /** Loads the first page, or returns what is already loaded. */
  fetch(): Promise<InfiniteData<TData, TPageParam>>;
  fetchNextPage(): Promise<InfiniteData<TData, TPageParam>>;
  fetchPreviousPage(): Promise<InfiniteData<TData, TPageParam>>;
  /** Discards every page and reloads from the first. */
  refetch(): Promise<InfiniteData<TData, TPageParam>>;
  subscribe(
    listener: (handle: InfiniteQueryHandle<TData, TPageParam>) => void,
  ): () => void;
}

/**
 * Holds the query cache and everything that operates on it.
 *
 * This is the data layer that sits above Celero's transport: the transport
 * cache answers "have I fetched this URL recently", while this answers "what
 * does the UI currently know, who is watching it, and when should it change".
 */
export class QueryClient {
  readonly #queries = new Map<string, Query>();
  readonly #mutations = new Set<Mutation<never, never, never, never>>();
  /** Keyed by hash; the prefix is kept parsed so lookups never re-decode it. */
  readonly #keyDefaults = new Map<
    string,
    { prefix: QueryKey; options: Partial<QueryOptions> }
  >();
  readonly #cacheListeners = new Listeners<[QueryCacheEvent]>();
  readonly #mutationListeners = new Listeners();
  #options: QueryClientOptions;
  #channel: BroadcastChannel | undefined;
  #applyingBroadcast = false;

  constructor(options: QueryClientOptions = {}) {
    this.#options = options;
    this.#setupBroadcast();
  }

  /* ---------------------------------------------------------------------- */
  /* Cache access                                                            */
  /* ---------------------------------------------------------------------- */

  /** Every query currently in the cache. */
  getAll(): Array<{
    queryKey: QueryKey;
    state: QueryState;
    isActive: boolean;
  }> {
    return [...this.#queries.values()].map((query) => ({
      queryKey: query.queryKey,
      state: query.state,
      isActive: query.isActive,
    }));
  }

  /**
   * Layers defaults under the given options: client-wide first, then any
   * registered for a matching key prefix, then the call's own options.
   */
  #merge<TData, TError>(
    options: QueryOptions<TData, TError, unknown>,
  ): QueryOptions<TData, TError, unknown> {
    const clientDefaults = this.#options.queries as
      | Partial<QueryOptions<TData, TError, unknown>>
      | undefined;
    const keyDefaults = this.getQueryDefaults(options.queryKey) as
      | Partial<QueryOptions<TData, TError, unknown>>
      | undefined;

    return { ...clientDefaults, ...keyDefaults, ...options };
  }

  /**
   * The options a query would actually run with: client-wide defaults, then
   * key-prefix defaults, then the given options.
   *
   * For bindings that need an effective value before the query exists —
   * `useSuspenseQuery` reads the effective `staleTime` this way.
   */
  defaultQueryOptions<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): QueryOptions<TData, TError, unknown> {
    return this.#merge(options);
  }

  /** Replaces the client-wide defaults. */
  setDefaultOptions(options: QueryClientOptions): void {
    this.#options = { ...this.#options, ...options };
  }

  /** The current client-wide defaults. */
  getDefaultOptions(): QueryClientOptions {
    return this.#options;
  }

  /**
   * Registers defaults for every query under a key prefix.
   *
   * Lets one place declare "anything under `["users"]` is fresh for a minute"
   * without repeating it at each call site.
   */
  setQueryDefaults(
    queryKey: QueryKey,
    options: Partial<Omit<QueryOptions, "queryKey" | "queryFn">>,
  ): void {
    this.#keyDefaults.set(hashKey(queryKey), { prefix: queryKey, options });
  }

  /** The defaults that apply to a key, with the longest prefix winning. */
  getQueryDefaults(queryKey: QueryKey): Partial<QueryOptions> | undefined {
    let matched: Partial<QueryOptions> | undefined;
    let matchedLength = -1;

    for (const { prefix, options } of this.#keyDefaults.values()) {
      if (prefix.length > matchedLength && matchesPrefix(queryKey, prefix)) {
        matched = options;
        matchedLength = prefix.length;
      }
    }
    return matched;
  }

  /**
   * Subscribes to mutation activity.
   *
   * Separate from query cache events: mutations are not cached entries, so a
   * `useIsMutating` built on the query channel would never hear about them.
   */
  subscribeMutations(listener: () => void): () => void {
    return this.#mutationListeners.add(listener);
  }

  #emitMutation(): void {
    this.#mutationListeners.schedule();
  }

  /** Subscribes to cache activity. The hook devtools and logging sit on. */
  subscribe(listener: (event: QueryCacheEvent) => void): () => void {
    return this.#cacheListeners.add(listener);
  }

  #emit(type: QueryCacheEvent["type"], query: Query): void {
    if (this.#cacheListeners.size === 0) return;
    this.#cacheListeners.schedule({
      type,
      queryKey: query.queryKey,
      state: query.state,
    });
  }

  /** Finds or creates the query for these options, applying defaults. */
  #resolve<TData, TError>(
    options: QueryOptions<TData, TError, unknown>,
  ): Query<TData, TError> {
    return this.#obtain(this.#merge(options));
  }

  /** Finds or creates the query for options that already carry defaults. */
  #obtain<TData, TError>(
    merged: QueryOptions<TData, TError, unknown>,
  ): Query<TData, TError> {
    const hash = hashKey(merged.queryKey);
    const existing = this.#queries.get(hash) as
      | Query<TData, TError>
      | undefined;

    if (existing) {
      existing.options = merged;
      return existing;
    }

    const query = new Query<TData, TError>(merged, (collected) => {
      this.#queries.delete(collected.hash);
      collected.dispose();
    });
    this.#queries.set(hash, query as Query);
    this.#emit("added", query as Query);
    // `watch`, not `subscribe`: an event listener must not keep the query alive.
    query.watch(() => this.#emit("updated", query as Query));
    return query;
  }

  /**
   * A query that exists only to hold data written directly into the cache.
   *
   * Writing to a key nobody has fetched is legitimate — prefilling from a list
   * response, or hydrating from storage — so the slot is created with a
   * function that explains itself if anything ever tries to fetch it.
   */
  #placeholder(key: QueryKey): Query<unknown, unknown> {
    const queryFn = () => {
      throw new ConfigError(
        `No query function registered for ${hashKey(key)}. Fetch or observe this key before refetching it.`,
      );
    };
    // Marked so bulk refetches skip it; retrying a guaranteed failure three
    // times with backoff is the opposite of helpful.
    (queryFn as { noFetcher?: boolean }).noFetcher = true;

    return this.#resolve<unknown, unknown>({
      queryKey: key,
      queryFn,
      retry: false,
    });
  }

  /** Reads cached data without fetching. */
  getQueryData<TData = unknown>(key: QueryKey): TData | undefined {
    return this.#queries.get(hashKey(key))?.state.data as TData | undefined;
  }

  /**
   * Writes cached data directly.
   *
   * The building block for optimistic updates: apply the expected result now,
   * and roll back by calling this again with the captured previous value.
   */
  setQueryData<TData = unknown>(
    key: QueryKey,
    updater: TData | ((previous: TData | undefined) => TData),
  ): TData | undefined {
    const query =
      (this.#queries.get(hashKey(key)) as Query<TData> | undefined) ??
      (this.#placeholder(key) as unknown as Query<TData>);

    const next = query.setData(updater);
    this.#broadcast({ type: "set", key, data: next, updatedAt: Date.now() });
    return next;
  }

  /* ---------------------------------------------------------------------- */
  /* Fetching                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * Fetches, reusing cached data while it is still fresh.
   *
   * Resolves with `undefined` when the fetch was paused for being offline and
   * nothing was cached — see `networkMode`.
   */
  async fetchQuery<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): Promise<TData | undefined> {
    const query = this.#resolve(options);

    if (!query.isStale() && query.state.data !== undefined)
      return query.state.data;
    return query.fetch();
  }

  /** Warms the cache without caring about the result. */
  async prefetchQuery<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): Promise<void> {
    await this.fetchQuery(options).catch(() => undefined);
  }

  /** Returns cached data if present, otherwise fetches it. */
  async ensureQueryData<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): Promise<TData | undefined> {
    const cached = this.getQueryData<TData>(options.queryKey);
    if (cached !== undefined) return cached;
    return this.fetchQuery(options);
  }

  /** Forces a fetch, ignoring staleness. */
  async refetchQuery<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): Promise<TData | undefined> {
    return this.#resolve(options).fetch();
  }

  /* ---------------------------------------------------------------------- */
  /* Observation                                                             */
  /* ---------------------------------------------------------------------- */

  /**
   * Watches a query, calling `listener` whenever its state changes.
   *
   * The returned handle is the seam a framework binding sits on: a React hook
   * is this plus `useSyncExternalStore`.
   */
  observe<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
    listener: (state: ObserverState<TData, TError>) => void,
  ): QueryObserverHandle<TData, TError> {
    const observer = this.watchQuery(options);
    observer.subscribe(listener);
    // `unsubscribe` is `destroy`, which drops this listener along with the rest.
    return observer.handle();
  }

  /**
   * Creates an observer without activating it.
   *
   * Nothing is fetched until something subscribes, which is what lets a React
   * hook build one during render without firing a request per render pass.
   */
  watchQuery<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): QueryObserver<TData, TError> {
    return new QueryObserver<TData, TError>(
      options,
      (merged) => this.#obtain(merged),
      (next) => this.#merge(next),
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Invalidation and cancellation                                           */
  /* ---------------------------------------------------------------------- */

  #match(filters: QueryFilters | QueryKey | undefined): Query[] {
    const normalized: QueryFilters = Array.isArray(filters)
      ? { queryKey: filters as QueryKey }
      : ((filters as QueryFilters | undefined) ?? {});

    return [...this.#queries.values()].filter((query) => {
      if (normalized.queryKey) {
        const matches = normalized.exact
          ? query.hash === hashKey(normalized.queryKey)
          : matchesPrefix(query.queryKey, normalized.queryKey);
        if (!matches) return false;
      }
      if (normalized.type === "active" && !query.isActive) return false;
      if (normalized.type === "inactive" && query.isActive) return false;
      if (
        normalized.stale !== undefined &&
        query.isStale() !== normalized.stale
      )
        return false;
      if (
        normalized.predicate &&
        !normalized.predicate({ queryKey: query.queryKey, state: query.state })
      ) {
        return false;
      }
      return true;
    });
  }

  /**
   * Marks matching queries stale and refetches the ones being watched.
   *
   * Unwatched queries are left stale rather than refetched — nothing is
   * displaying them, so the request would be wasted.
   */
  async invalidateQueries(filters?: QueryFilters | QueryKey): Promise<void> {
    const matched = this.#match(filters);
    for (const query of matched) query.invalidate();

    await Promise.all(
      matched
        .filter((query) => query.isActive && query.isFetchable)
        .map((query) => query.refetch().catch(() => undefined)),
    );

    this.#broadcast({
      type: "invalidate",
      filters: Array.isArray(filters) ? filters : undefined,
    });
  }

  /** Refetches matching queries immediately, watched or not. */
  async refetchQueries(filters?: QueryFilters | QueryKey): Promise<void> {
    await Promise.all(
      this.#match(filters)
        .filter((query) => query.isFetchable)
        .map((query) => query.refetch().catch(() => undefined)),
    );
  }

  /** Aborts in-flight fetches for matching queries, keeping their data. */
  cancelQueries(filters?: QueryFilters | QueryKey): void {
    for (const query of this.#match(filters)) query.cancel();
  }

  /** Drops matching queries from the cache entirely. */
  removeQueries(filters?: QueryFilters | QueryKey): void {
    for (const query of this.#match(filters)) {
      query.dispose();
      this.#queries.delete(query.hash);
      this.#emit("removed", query);
    }
  }

  /** Reads state without fetching. */
  getQueryState<TData = unknown, TError = unknown>(
    queryKey: QueryKey,
  ): QueryState<TData, TError> | undefined {
    return this.#queries.get(hashKey(queryKey))?.state as
      | QueryState<TData, TError>
      | undefined;
  }

  /** Reads every match, as `[queryKey, data]` pairs. */
  getQueriesData<TData = unknown>(
    filters?: QueryFilters | QueryKey,
  ): Array<[QueryKey, TData | undefined]> {
    return this.#match(filters).map((query) => [
      query.queryKey,
      query.state.data as TData,
    ]);
  }

  /** Writes to every match. Useful for applying one change across a list. */
  setQueriesData<TData = unknown>(
    filters: QueryFilters | QueryKey,
    updater: TData | ((previous: TData | undefined) => TData),
  ): void {
    notifyManager.batch(() => {
      for (const query of this.#match(filters)) {
        const data = (query as Query<TData>).setData(updater);
        // Same cross-tab contract as `setQueryData`: a bulk write is still a write.
        this.#broadcast({
          type: "set",
          key: query.queryKey,
          data,
          updatedAt: query.state.dataUpdatedAt,
        });
      }
    });
  }

  /**
   * Returns matches to their initial state, discarding data and errors.
   *
   * Unlike `invalidateQueries`, which keeps showing stale data while it
   * refreshes, this clears it — the right choice after signing out.
   */
  resetQueries(filters?: QueryFilters | QueryKey): void {
    notifyManager.batch(() => {
      for (const query of this.#match(filters)) query.reset();
    });
  }

  /** How many matching queries are fetching. For a global loading indicator. */
  isFetching(filters?: QueryFilters | QueryKey): number {
    return this.#match(filters).filter(
      (query) => query.state.fetchStatus === "fetching",
    ).length;
  }

  /** How many mutations this client is tracking. Exposed so leaks are testable. */
  get mutationCount(): number {
    return this.#mutations.size;
  }

  /** How many mutations are in flight. */
  isMutating(): number {
    let count = 0;
    for (const mutation of this.#mutations) {
      if (mutation.state.status === "pending") count += 1;
    }
    return count;
  }

  /** Runs mutations that were paused while offline. */
  async resumePausedMutations(): Promise<void> {
    const paused = [...this.#mutations].filter((mutation) => mutation.isQueued);
    await Promise.all(
      paused.map((mutation) => mutation.resume().catch(() => undefined)),
    );
  }

  /** Empties the cache and releases every timer. */
  clear(): void {
    for (const query of this.#queries.values()) query.dispose();
    this.#queries.clear();
  }

  /** Number of queries held. */
  get size(): number {
    return this.#queries.size;
  }

  /* ---------------------------------------------------------------------- */
  /* Mutations                                                               */
  /* ---------------------------------------------------------------------- */

  /** Creates a mutation. Call `.mutate(variables)` to run it. */
  mutation<
    TData = unknown,
    TError = unknown,
    TVariables = void,
    TContext = unknown,
  >(
    options: MutationOptions<TData, TError, TVariables, TContext>,
  ): {
    mutate: (variables: TVariables) => Promise<TData>;
    cancel: () => void;
    reset: () => void;
    subscribe: (
      listener: (state: MutationState<TData, TError, TVariables>) => void,
    ) => () => void;
    getState: () => MutationState<TData, TError, TVariables>;
    dispose: () => void;
  } {
    const merged = {
      ...this.#options.mutations,
      ...options,
    } as MutationOptions<TData, TError, TVariables, TContext>;
    const mutation = new Mutation<TData, TError, TVariables, TContext>(merged);
    const tracked = mutation as unknown as Mutation<never, never, never, never>;
    this.#mutations.add(tracked);

    // Keep `isMutating()` and its observers current.
    mutation.subscribe(() => this.#emitMutation());

    return {
      mutate: (variables) => mutation.mutate(variables),
      cancel: () => mutation.cancel(),
      reset: () => mutation.reset(),
      subscribe: (listener) => mutation.subscribe(listener),
      getState: () => mutation.state,
      // Without this every `useMutation` mount would leave a mutation behind
      // for the lifetime of the client.
      dispose: () => {
        mutation.cancel();
        this.#mutations.delete(tracked);
        this.#emitMutation();
      },
    };
  }

  /* ---------------------------------------------------------------------- */
  /* Infinite queries                                                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Creates a handle for a paginated resource.
   *
   * The options are captured once, so `fetchNextPage()` takes no arguments —
   * repeating the whole option object on every call was the clumsiest part of
   * the earlier shape, and the easiest thing to get subtly wrong.
   */
  infiniteQuery<TData = unknown, TError = unknown, TPageParam = unknown>(
    options: InfiniteQueryOptions<TData, TError, TPageParam>,
  ): InfiniteQueryHandle<TData, TPageParam> {
    const read = () =>
      this.getQueryData<InfiniteData<TData, TPageParam>>(options.queryKey);

    const load = async (
      direction: "forward" | "backward",
      param: TPageParam,
    ): Promise<InfiniteData<TData, TPageParam>> => {
      const query = this.#resolve<InfiniteData<TData, TPageParam>, TError>({
        ...(options as unknown as QueryOptions<
          InfiniteData<TData, TPageParam>,
          TError,
          unknown
        >),
        queryFn: infiniteQueryFn(options, read, direction, param) as never,
      });

      // Each page is a fresh request, so staleness must not short-circuit it.
      query.invalidate();
      // A page load paused for being offline resolves with nothing, so fall
      // back to the pages already held rather than widening the handle's type.
      const loaded = await query.fetch();
      return loaded ?? read() ?? EMPTY_PAGES;
    };

    const page = async (direction: "forward" | "backward") => {
      const param =
        direction === "forward"
          ? nextPageParam(read(), options)
          : previousPageParam(read(), options);
      if (param === NO_MORE_PAGES) return read() ?? EMPTY_PAGES;
      return load(direction, param);
    };

    const handle: InfiniteQueryHandle<TData, TPageParam> = {
      get data() {
        return read();
      },
      get pages() {
        return read()?.pages ?? [];
      },
      get hasNextPage() {
        return hasNextPage(read(), options);
      },
      get hasPreviousPage() {
        return hasPreviousPage(read(), options);
      },
      get isFetching() {
        return this.getState().isFetching;
      },
      getState: () => {
        const query = this.#queries.get(hashKey(options.queryKey));
        return (query?.state ?? EMPTY_STATE) as QueryState<
          InfiniteData<TData, TPageParam>,
          TError
        >;
      },
      fetch: async () => {
        const existing = read();
        if (existing && existing.pages.length > 0) return existing;
        return load("forward", options.initialPageParam);
      },
      fetchNextPage: () => page("forward"),
      fetchPreviousPage: () => page("backward"),
      refetch: async () => {
        this.removeQueries({ queryKey: options.queryKey, exact: true });
        return load("forward", options.initialPageParam);
      },
      subscribe: (listener) => {
        const query = this.#resolve<InfiniteData<TData, TPageParam>, TError>(
          options as unknown as QueryOptions<
            InfiniteData<TData, TPageParam>,
            TError,
            unknown
          >,
        );
        return query.subscribe(() => listener(handle));
      },
    };

    return handle;
  }

  /* ---------------------------------------------------------------------- */
  /* Persistence and cross-tab sync                                          */
  /* ---------------------------------------------------------------------- */

  /** Serializes successful query data. */
  dehydrate(): PersistedCache {
    return {
      version: CACHE_VERSION,
      savedAt: Date.now(),
      entries: [...this.#queries.values()]
        .filter(
          (query) =>
            query.state.status === "success" && query.state.data !== undefined,
        )
        .map((query) => ({
          queryKey: query.queryKey,
          data: query.state.data,
          dataUpdatedAt: query.state.dataUpdatedAt,
        })),
    };
  }

  /**
   * Restores serialized data into the cache.
   *
   * Entries keep their original `dataUpdatedAt`, so anything already past its
   * `staleTime` refetches on first observation instead of showing stale data
   * as though it were fresh.
   */
  hydrate(cache: PersistedCache | undefined, maxAge = Infinity): void {
    if (!cache || cache.version !== CACHE_VERSION) return;

    const now = Date.now();
    for (const entry of cache.entries) {
      if (now - entry.dataUpdatedAt > maxAge) continue;

      this.#placeholder(entry.queryKey).setData(
        entry.data,
        entry.dataUpdatedAt,
      );
    }
  }

  /** Loads persisted data via the configured persister. */
  async restore(maxAge?: number): Promise<void> {
    const persister = this.#options.persister;
    if (!persister) return;
    this.hydrate(await persister.load(), maxAge);
  }

  /** Writes the cache out via the configured persister. */
  async persist(): Promise<void> {
    const persister = this.#options.persister;
    if (!persister) return;
    await persister.save(this.dehydrate());
  }

  #setupBroadcast(): void {
    const broadcast = this.#options.broadcast;
    if (!broadcast || typeof BroadcastChannel === "undefined") return;

    const name = typeof broadcast === "string" ? broadcast : "celero-query";
    this.#channel = new BroadcastChannel(name);

    this.#channel.addEventListener("message", (event: MessageEvent) => {
      const message = event.data as CrossTabMessage;

      // Guard against echoing a message straight back out again.
      this.#applyingBroadcast = true;
      try {
        if (message.type === "set") {
          const query = this.#queries.get(hashKey(message.key));
          query?.setData(message.data, message.updatedAt);
        } else {
          for (const query of this.#match(message.filters)) query.invalidate();
        }
      } finally {
        this.#applyingBroadcast = false;
      }
    });
  }

  #broadcast(message: CrossTabMessage): void {
    if (!this.#channel || this.#applyingBroadcast) return;
    try {
      this.#channel.postMessage(message);
    } catch {
      // Unstructured-cloneable data cannot cross tabs; local state is still correct.
    }
  }

  /**
   * Releases everything this client holds: the broadcast channel, the cache,
   * tracked mutations, registered key defaults and every listener.
   *
   * Mutations and listeners are not cache entries, so `clear()` leaves them
   * alone — without releasing them here a per-request server client would
   * accumulate both for the lifetime of the process.
   */
  destroy(): void {
    this.#channel?.close();
    this.#channel = undefined;
    this.clear();

    for (const mutation of this.#mutations) mutation.cancel();
    this.#mutations.clear();
    this.#keyDefaults.clear();
    this.#cacheListeners.clear();
    this.#mutationListeners.clear();
  }
}

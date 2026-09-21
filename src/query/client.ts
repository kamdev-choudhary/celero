import {
  NO_MORE_PAGES,
  hasNextPage,
  hasPreviousPage,
  infiniteQueryFn,
  nextPageParam,
  previousPageParam,
} from "./infinite.js";
import { hashKey, matchesPrefix, type QueryKey } from "./keys.js";
import { Mutation } from "./mutation.js";
import { QueryObserver, type ObserverState, type QueryObserverHandle } from "./observer.js";
import { Query } from "./query.js";
import type {
  InfiniteData,
  InfiniteQueryOptions,
  MutationOptions,
  MutationState,
  PersistedCache,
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
  readonly #options: QueryClientOptions;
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
  getAll(): Array<{ key: QueryKey; state: QueryState; isActive: boolean }> {
    return [...this.#queries.values()].map((query) => ({
      key: query.key,
      state: query.state,
      isActive: query.isActive,
    }));
  }

  /** Layers client-level query defaults under the given options. */
  #merge<TData, TError>(
    options: QueryOptions<TData, TError, unknown>,
  ): QueryOptions<TData, TError, unknown> {
    const defaults = this.#options.queries as
      | Partial<QueryOptions<TData, TError, unknown>>
      | undefined;
    return { ...defaults, ...options };
  }

  /** Finds or creates the query for these options. */
  #resolve<TData, TError>(options: QueryOptions<TData, TError, unknown>): Query<TData, TError> {
    const hash = hashKey(options.key);
    const merged = this.#merge(options);
    const existing = this.#queries.get(hash) as Query<TData, TError> | undefined;

    if (existing) {
      existing.options = merged;
      return existing;
    }

    const query = new Query<TData, TError>(merged, (collected) => {
      this.#queries.delete(collected.hash);
      collected.dispose();
    });
    this.#queries.set(hash, query as Query);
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
    return this.#resolve<unknown, unknown>({
      key,
      fn: () => {
        throw new Error(
          `No query function registered for ${hashKey(key)}. Fetch or observe this key before refetching it.`,
        );
      },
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

  /** Fetches, reusing cached data while it is still fresh. */
  async fetchQuery<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): Promise<TData> {
    const query = this.#resolve(options);

    if (!query.isStale() && query.state.data !== undefined) return query.state.data;
    return query.fetch(this.#merge(options));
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
  ): Promise<TData> {
    const cached = this.getQueryData<TData>(options.key);
    if (cached !== undefined) return cached;
    return this.fetchQuery(options);
  }

  /** Forces a fetch, ignoring staleness. */
  async refetchQuery<TData = unknown, TError = unknown>(
    options: QueryOptions<TData, TError, unknown>,
  ): Promise<TData> {
    return this.#resolve(options).fetch(this.#merge(options));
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
    const observer = new QueryObserver<TData, TError>(
      this.#merge(options),
      (next) => this.#resolve(next),
      listener,
    );
    return observer.handle();
  }

  /* ---------------------------------------------------------------------- */
  /* Invalidation and cancellation                                           */
  /* ---------------------------------------------------------------------- */

  #match(filters: QueryFilters | QueryKey | undefined): Query[] {
    const normalized: QueryFilters = Array.isArray(filters)
      ? { key: filters as QueryKey }
      : ((filters as QueryFilters | undefined) ?? {});

    return [...this.#queries.values()].filter((query) => {
      if (normalized.key) {
        const matches = normalized.exact
          ? query.hash === hashKey(normalized.key)
          : matchesPrefix(query.key, normalized.key);
        if (!matches) return false;
      }
      if (normalized.type === "active" && !query.isActive) return false;
      if (normalized.type === "inactive" && query.isActive) return false;
      if (normalized.stale !== undefined && query.isStale() !== normalized.stale) return false;
      if (normalized.predicate && !normalized.predicate({ key: query.key, state: query.state })) {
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
      matched.filter((query) => query.isActive).map((query) => query.fetch().catch(() => undefined)),
    );

    this.#broadcast({ type: "invalidate", filters: Array.isArray(filters) ? filters : undefined });
  }

  /** Refetches matching queries immediately, watched or not. */
  async refetchQueries(filters?: QueryFilters | QueryKey): Promise<void> {
    await Promise.all(this.#match(filters).map((query) => query.fetch().catch(() => undefined)));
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
    }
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
  mutation<TData = unknown, TError = unknown, TVariables = void, TContext = unknown>(
    options: MutationOptions<TData, TError, TVariables, TContext>,
  ): {
    mutate: (variables: TVariables) => Promise<TData>;
    cancel: () => void;
    reset: () => void;
    subscribe: (listener: (state: MutationState<TData, TError, TVariables>) => void) => () => void;
    getState: () => MutationState<TData, TError, TVariables>;
  } {
    const merged = { ...this.#options.mutations, ...options } as MutationOptions<
      TData,
      TError,
      TVariables,
      TContext
    >;
    const mutation = new Mutation<TData, TError, TVariables, TContext>(merged);
    this.#mutations.add(mutation as unknown as Mutation<never, never, never, never>);

    return {
      mutate: (variables) => mutation.mutate(variables),
      cancel: () => mutation.cancel(),
      reset: () => mutation.reset(),
      subscribe: (listener) => mutation.subscribe(listener),
      getState: () => mutation.state,
    };
  }

  /* ---------------------------------------------------------------------- */
  /* Infinite queries                                                        */
  /* ---------------------------------------------------------------------- */

  /** Loads the first page of an infinite query. */
  async fetchInfiniteQuery<TData = unknown, TError = unknown, TPageParam = unknown>(
    options: InfiniteQueryOptions<TData, TError, TPageParam>,
  ): Promise<InfiniteData<TData, TPageParam>> {
    const current = () => this.getQueryData<InfiniteData<TData, TPageParam>>(options.key);
    const existing = current();
    if (existing && existing.pages.length > 0) return existing;

    return this.#fetchPage(options, "forward", options.initialPageParam);
  }

  /** Loads the page after the last one, if there is one. */
  async fetchNextPage<TData = unknown, TError = unknown, TPageParam = unknown>(
    options: InfiniteQueryOptions<TData, TError, TPageParam>,
  ): Promise<InfiniteData<TData, TPageParam>> {
    const data = this.getQueryData<InfiniteData<TData, TPageParam>>(options.key);
    const param = nextPageParam(data, options);
    if (param === NO_MORE_PAGES) return data ?? { pages: [], pageParams: [] };

    return this.#fetchPage(options, "forward", param);
  }

  /** Loads the page before the first one, if there is one. */
  async fetchPreviousPage<TData = unknown, TError = unknown, TPageParam = unknown>(
    options: InfiniteQueryOptions<TData, TError, TPageParam>,
  ): Promise<InfiniteData<TData, TPageParam>> {
    const data = this.getQueryData<InfiniteData<TData, TPageParam>>(options.key);
    const param = previousPageParam(data, options);
    if (param === NO_MORE_PAGES) return data ?? { pages: [], pageParams: [] };

    return this.#fetchPage(options, "backward", param);
  }

  async #fetchPage<TData, TError, TPageParam>(
    options: InfiniteQueryOptions<TData, TError, TPageParam>,
    direction: "forward" | "backward",
    param: TPageParam,
  ): Promise<InfiniteData<TData, TPageParam>> {
    const current = () => this.getQueryData<InfiniteData<TData, TPageParam>>(options.key);

    const query = this.#resolve<InfiniteData<TData, TPageParam>, TError>({
      ...(options as unknown as QueryOptions<InfiniteData<TData, TPageParam>, TError, unknown>),
      fn: infiniteQueryFn(options, current, direction, param) as never,
    });

    // Each page is a fresh fetch, so staleness must not short-circuit it.
    query.invalidate();
    return query.fetch();
  }

  /** Whether more pages exist in either direction. */
  pageInfo<TData = unknown, TError = unknown, TPageParam = unknown>(
    options: InfiniteQueryOptions<TData, TError, TPageParam>,
  ): { hasNextPage: boolean; hasPreviousPage: boolean } {
    const data = this.getQueryData<InfiniteData<TData, TPageParam>>(options.key);
    return {
      hasNextPage: hasNextPage(data, options),
      hasPreviousPage: hasPreviousPage(data, options),
    };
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
        .filter((query) => query.state.status === "success" && query.state.data !== undefined)
        .map((query) => ({
          key: query.key,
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

      this.#placeholder(entry.key).setData(entry.data, entry.dataUpdatedAt);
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

    this.#channel.onmessage = (event: MessageEvent) => {
      const message = event.data as
        | { type: "set"; key: QueryKey; data: unknown; updatedAt: number }
        | { type: "invalidate"; filters?: QueryKey };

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
    };
  }

  #broadcast(message: unknown): void {
    if (!this.#channel || this.#applyingBroadcast) return;
    try {
      this.#channel.postMessage(message);
    } catch {
      // Unstructured-cloneable data cannot cross tabs; local state is still correct.
    }
  }

  /** Closes the broadcast channel and releases timers. */
  destroy(): void {
    this.#channel?.close();
    this.#channel = undefined;
    this.clear();
  }
}

import { unref } from "../core/timer.js";
import { mustWaitForNetwork } from "./focus.js";
import { Listeners } from "./notify.js";
import { replaceEqualDeep } from "./structural.js";
import { hashKey, type QueryKey } from "./keys.js";
import { withRetry } from "./retry.js";
import type { QueryOptions, QueryState } from "./types.js";

/**
 * Builds a query state with every derived flag filled in.
 *
 * The one place a `QueryState` is assembled from scratch, so the initial
 * state, a reset and the empty placeholder an infinite handle reports before
 * its first fetch cannot drift apart.
 */
export function createQueryState<TData = unknown, TError = unknown>(
  data?: TData,
  dataUpdatedAt = 0,
): QueryState<TData, TError> {
  const hasData = data !== undefined;
  return deriveFlags<TData, TError>(
    {
      status: hasData ? "success" : "pending",
      fetchStatus: "idle",
      data,
      error: undefined,
      dataUpdatedAt: hasData ? dataUpdatedAt : 0,
      errorUpdatedAt: 0,
      failureCount: 0,
      isPlaceholder: false,
    },
    true,
  );
}

type BaseState<TData, TError> = Omit<
  QueryState<TData, TError>,
  "isStale" | "isFetching" | "isSuccess" | "isError" | "isPending" | "isLoading" | "isRefetching"
>;

function deriveFlags<TData, TError>(
  state: BaseState<TData, TError>,
  isStale: boolean,
): QueryState<TData, TError> {
  const isFetching = state.fetchStatus === "fetching";
  const isPending = state.status === "pending";
  return {
    ...state,
    isStale,
    isFetching,
    isSuccess: state.status === "success",
    isError: state.status === "error",
    isPending,
    isLoading: isPending && isFetching,
    isRefetching: isFetching && !isPending,
  };
}

/**
 * One cached query.
 *
 * Owns its state, its in-flight promise and its observers. Concurrent fetches
 * of the same query share a single promise, which is the query-level
 * counterpart to transport deduplication.
 */
export class Query<TData = unknown, TError = unknown> {
  readonly queryKey: QueryKey;
  readonly hash: string;

  state: QueryState<TData, TError>;
  options: QueryOptions<TData, TError, unknown>;

  readonly #observers = new Listeners();
  /**
   * Listeners that watch state without counting as observers.
   *
   * Cache events and devtools must not keep a query alive or make it look
   * active — only a real consumer should do that.
   */
  readonly #watchers = new Listeners();
  #promise: Promise<TData> | undefined;
  #controller: AbortController | undefined;
  #gcTimer: ReturnType<typeof setTimeout> | undefined;
  #onGarbageCollect: (query: Query<TData, TError>) => void;

  constructor(
    options: QueryOptions<TData, TError, unknown>,
    onGarbageCollect: (query: Query<TData, TError>) => void,
  ) {
    this.queryKey = options.queryKey;
    this.hash = hashKey(options.queryKey);
    this.options = options;
    this.#onGarbageCollect = onGarbageCollect;

    const initial = typeof options.initialData === "function"
      ? (options.initialData as () => TData)()
      : options.initialData;

    this.state = createQueryState<TData, TError>(
      initial,
      options.initialDataUpdatedAt ?? Date.now(),
    );
    this.state.isStale = this.isStale();
  }

  /**
   * False for a slot that only holds data written directly into the cache.
   *
   * `setQueryData` and `hydrate` create entries with no real fetcher;
   * refetching one can only fail, so bulk operations skip it.
   */
  get isFetchable(): boolean {
    return (this.options.queryFn as { noFetcher?: boolean }).noFetcher !== true;
  }

  get observerCount(): number {
    return this.#observers.size;
  }

  get isActive(): boolean {
    return this.#observers.size > 0;
  }

  /** True when the data is older than `staleTime`. */
  isStale(now = Date.now()): boolean {
    return this.#isStaleAt(this.state.dataUpdatedAt, now);
  }

  #isStaleAt(dataUpdatedAt: number, now = Date.now()): boolean {
    if (dataUpdatedAt === 0) return true;
    return now - dataUpdatedAt >= (this.options.staleTime ?? 0);
  }

  subscribe(listener: () => void): () => void {
    const remove = this.#observers.add(listener);
    this.#cancelGarbageCollection();

    return () => {
      remove();
      if (this.#observers.size === 0) this.#scheduleGarbageCollection();
    };
  }

  /** Watches state changes without affecting observer count or collection. */
  watch(listener: () => void): () => void {
    return this.#watchers.add(listener);
  }

  #setState(patch: Partial<BaseState<TData, TError>>): void {
    const next = { ...this.state, ...patch };
    this.state = deriveFlags(next, this.#isStaleAt(next.dataUpdatedAt));
    // Batched, so twenty invalidations become one render pass rather than twenty.
    this.#observers.schedule();
    this.#watchers.schedule();
  }

  /** Applies structural sharing against the current data, unless disabled. */
  #share(next: TData): TData {
    return this.options.structuralSharing === false
      ? next
      : replaceEqualDeep(this.state.data, next);
  }

  #scheduleGarbageCollection(): void {
    this.#cancelGarbageCollection();
    const gcTime = this.options.gcTime ?? 300_000;
    if (gcTime === Infinity) return;

    this.#gcTimer = unref(
      setTimeout(() => {
        // Only collect if nobody subscribed in the meantime.
        if (this.#observers.size === 0) this.#onGarbageCollect(this);
      }, gcTime),
    );
  }

  #cancelGarbageCollection(): void {
    if (this.#gcTimer !== undefined) {
      clearTimeout(this.#gcTimer);
      this.#gcTimer = undefined;
    }
  }

  /** Writes data directly, as `setQueryData` and optimistic updates do. */
  setData(updater: TData | ((previous: TData | undefined) => TData), updatedAt = Date.now()): TData {
    const produced =
      typeof updater === "function"
        ? (updater as (previous: TData | undefined) => TData)(this.state.data)
        : updater;

    const next = this.#share(produced);

    this.#setState({
      data: next,
      status: "success",
      error: undefined,
      dataUpdatedAt: updatedAt,
      isPlaceholder: false,
    });
    return next;
  }

  /**
   * Returns to the initial state, discarding data and errors.
   *
   * Distinct from `invalidate`, which keeps the data visible while it
   * refreshes. Resetting is what you want after signing out.
   */
  reset(): void {
    this.cancel();
    this.#setState(createQueryState<TData, TError>());
  }

  /** Marks the data stale without discarding it. */
  invalidate(): void {
    this.#setState({ dataUpdatedAt: 0 });
  }

  /** Aborts an in-flight fetch. The cached data is left untouched. */
  cancel(): void {
    this.#controller?.abort();
    this.#controller = undefined;
    this.#promise = undefined;
    // `"paused"` too: a fetch waiting for the network is still a fetch.
    if (this.state.fetchStatus !== "idle") this.#setState({ fetchStatus: "idle" });
  }

  /**
   * Fetches, or joins the fetch already running.
   *
   * Sharing `#promise` is what makes ten components mounting at once produce
   * one request rather than ten.
   */
  fetch(options?: QueryOptions<TData, TError, unknown>): Promise<TData | undefined> {
    if (options) this.options = options;
    if (this.#promise) return this.#promise;

    // A request that cannot reach the network should wait, not burn retries.
    // Resolving with the cached data — which may be nothing at all — is why
    // this returns `TData | undefined` rather than pretending otherwise.
    // `"offlineFirst"` skips this and makes one attempt regardless; its
    // retries pause instead (see `#run`).
    if (mustWaitForNetwork(this.options.networkMode)) {
      this.#setState({ fetchStatus: "paused" });
      return Promise.resolve(this.state.data);
    }

    const controller = new AbortController();
    this.#controller = controller;

    this.#setState({ fetchStatus: "fetching", failureCount: 0 });

    const promise = this.#run(controller.signal)
      .then((raw) => {
        if (controller.signal.aborted) return raw;
        const data = this.#share(raw);
        this.#setState({
          status: "success",
          data,
          error: undefined,
          dataUpdatedAt: Date.now(),
          fetchStatus: "idle",
          isPlaceholder: false,
        });
        return data;
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          this.#setState({
            status: this.state.data === undefined ? "error" : this.state.status,
            error: error as TError,
            errorUpdatedAt: Date.now(),
            fetchStatus: "idle",
          });
        }
        throw error;
      })
      .finally(() => {
        // Guarded: cancelling and refetching means an older attempt can settle
        // after a newer one started, and clearing unconditionally would strand
        // the new flight so the next caller opened a third request.
        if (this.#promise === promise) this.#promise = undefined;
        if (this.#controller === controller) this.#controller = undefined;
      });

    this.#promise = promise;
    return promise;
  }

  /**
   * Starts a fetch guaranteed to be newer than anything already in flight.
   *
   * `fetch()` joins an existing request, which is right for deduplication but
   * wrong after an invalidation: a read that started before a write landed
   * returns pre-write data, and joining it would cache that as fresh. Waiting
   * for the stale attempt to finish costs one round trip and guarantees the
   * result reflects the invalidation.
   */
  async refetch(options?: QueryOptions<TData, TError, unknown>): Promise<TData | undefined> {
    const inFlight = this.#promise;
    if (inFlight) await inFlight.catch(() => undefined);
    return this.fetch(options);
  }

  /** Runs the query function, retrying per the shared policy. */
  #run(signal: AbortSignal): Promise<TData> {
    return withRetry<TData, TError>(
      () =>
        this.options.queryFn({
          queryKey: this.queryKey,
          signal,
          pageParam: undefined,
          direction: "forward",
        }),
      this.options,
      // Reads are safe to replay, so they retry by default.
      3,
      signal,
      (failureCount) => this.#setState({ failureCount }),
      {
        networkMode: this.options.networkMode,
        onPause: () => this.#setState({ fetchStatus: "paused" }),
        onContinue: () => this.#setState({ fetchStatus: "fetching" }),
      },
    );
  }

  /** Releases timers. Called when the query leaves the cache. */
  dispose(): void {
    this.#cancelGarbageCollection();
    this.#controller?.abort();
  }
}

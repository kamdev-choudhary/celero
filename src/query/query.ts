import { unref } from "../core/timer.js";
import { onlineManager } from "./focus.js";
import { notifyManager } from "./notify.js";
import { replaceEqualDeep } from "./structural.js";
import { hashKey, type QueryKey } from "./keys.js";
import { withRetry } from "./retry.js";
import type { QueryOptions, QueryState } from "./types.js";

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

  readonly #observers = new Set<() => void>();
  /**
   * Listeners that watch state without counting as observers.
   *
   * Cache events and devtools must not keep a query alive or make it look
   * active — only a real consumer should do that.
   */
  readonly #watchers = new Set<() => void>();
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

    this.state = {
      status: initial !== undefined ? "success" : "pending",
      fetchStatus: "idle",
      data: initial,
      error: undefined,
      dataUpdatedAt: initial !== undefined ? (options.initialDataUpdatedAt ?? Date.now()) : 0,
      errorUpdatedAt: 0,
      failureCount: 0,
      isSuccess: initial !== undefined,
      isError: false,
      isPending: initial === undefined,
      isStale: true,
      isFetching: false,
      isLoading: initial === undefined,
      isRefetching: false,
      isPlaceholder: false,
    };
    this.#recomputeDerived();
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
    if (this.state.dataUpdatedAt === 0) return true;
    const staleTime = this.options.staleTime ?? 0;
    return now - this.state.dataUpdatedAt >= staleTime;
  }

  subscribe(listener: () => void): () => void {
    this.#observers.add(listener);
    this.#cancelGarbageCollection();

    return () => {
      this.#observers.delete(listener);
      if (this.#observers.size === 0) this.#scheduleGarbageCollection();
    };
  }

  #notify(): void {
    // Batched, so twenty invalidations become one render pass rather than twenty.
    for (const listener of this.#observers) notifyManager.schedule(listener);
    for (const listener of this.#watchers) notifyManager.schedule(listener);
  }

  /** Watches state changes without affecting observer count or collection. */
  watch(listener: () => void): () => void {
    this.#watchers.add(listener);
    return () => this.#watchers.delete(listener);
  }

  #recomputeDerived(): void {
    const state = this.state;
    state.isStale = this.isStale();
    state.isFetching = state.fetchStatus === "fetching";
    state.isSuccess = state.status === "success";
    state.isError = state.status === "error";
    state.isPending = state.status === "pending";
    state.isLoading = state.isPending && state.isFetching;
    state.isRefetching = state.isFetching && !state.isPending;
  }

  #setState(patch: Partial<QueryState<TData, TError>>): void {
    this.state = { ...this.state, ...patch };
    this.#recomputeDerived();
    this.#notify();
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

    const next =
      this.options.structuralSharing === false
        ? produced
        : replaceEqualDeep(this.state.data, produced);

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
    this.#setState({
      status: "pending",
      data: undefined,
      error: undefined,
      dataUpdatedAt: 0,
      errorUpdatedAt: 0,
      failureCount: 0,
      isPlaceholder: false,
    });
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
    if (this.state.fetchStatus === "fetching") this.#setState({ fetchStatus: "idle" });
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
    const networkMode = this.options.networkMode ?? "online";
    if (networkMode === "online" && !onlineManager.value) {
      this.#setState({ fetchStatus: "paused" });
      return Promise.resolve(this.state.data);
    }

    const controller = new AbortController();
    this.#controller = controller;

    this.#setState({ fetchStatus: "fetching", failureCount: 0 });

    const promise = this.#run(controller.signal)
      .then((raw) => {
        if (controller.signal.aborted) return raw;
        const data =
          this.options.structuralSharing === false
            ? raw
            : replaceEqualDeep(this.state.data, raw);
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
        }) as TData | Promise<TData>,
      this.options,
      // Reads are safe to replay, so they retry by default.
      3,
      signal,
      (failureCount) => this.#setState({ failureCount }),
    );
  }

  /** Releases timers. Called when the query leaves the cache. */
  dispose(): void {
    this.#cancelGarbageCollection();
    this.#controller?.abort();
  }
}

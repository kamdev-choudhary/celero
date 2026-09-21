import { unref } from "../core/timer.js";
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
  readonly key: QueryKey;
  readonly hash: string;

  state: QueryState<TData, TError>;
  options: QueryOptions<TData, TError, unknown>;

  readonly #observers = new Set<() => void>();
  #promise: Promise<TData> | undefined;
  #controller: AbortController | undefined;
  #gcTimer: ReturnType<typeof setTimeout> | undefined;
  #onGarbageCollect: (query: Query<TData, TError>) => void;

  constructor(
    options: QueryOptions<TData, TError, unknown>,
    onGarbageCollect: (query: Query<TData, TError>) => void,
  ) {
    this.key = options.key;
    this.hash = hashKey(options.key);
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
      isStale: true,
      isFetching: false,
      isLoading: initial === undefined,
      isRefetching: false,
      isPlaceholder: false,
    };
    this.#recomputeDerived();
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
    for (const listener of this.#observers) listener();
  }

  #recomputeDerived(): void {
    this.state.isStale = this.isStale();
    this.state.isFetching = this.state.fetchStatus === "fetching";
    this.state.isLoading = this.state.status === "pending" && this.state.isFetching;
    this.state.isRefetching = this.state.isFetching && this.state.status !== "pending";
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
    const next =
      typeof updater === "function"
        ? (updater as (previous: TData | undefined) => TData)(this.state.data)
        : updater;

    this.#setState({
      data: next,
      status: "success",
      error: undefined,
      dataUpdatedAt: updatedAt,
      isPlaceholder: false,
    });
    return next;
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
  fetch(options?: QueryOptions<TData, TError, unknown>): Promise<TData> {
    if (options) this.options = options;
    if (this.#promise) return this.#promise;

    const controller = new AbortController();
    this.#controller = controller;

    this.#setState({ fetchStatus: "fetching", failureCount: 0 });

    this.#promise = this.#run(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return data;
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
        this.#promise = undefined;
        if (this.#controller === controller) this.#controller = undefined;
      });

    return this.#promise;
  }

  /** Runs the query function, retrying per the shared policy. */
  #run(signal: AbortSignal): Promise<TData> {
    return withRetry<TData, TError>(
      () =>
        this.options.fn({
          key: this.key,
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

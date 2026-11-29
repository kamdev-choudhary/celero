import { unref } from "../core/timer.js";
import { focusManager, onlineManager } from "./focus.js";
import { hashKey } from "./keys.js";
import { Listeners } from "./notify.js";
import type { Query } from "./query.js";
import { replaceEqualDeep } from "./structural.js";
import type { QueryOptions, QueryState } from "./types.js";

/** The state an observer publishes, after `select` and placeholder handling. */
export interface ObserverState<TData = unknown, TError = unknown>
  extends Omit<QueryState<TData, TError>, "data"> {
  data: TData | undefined;
}

/** Controls returned alongside a subscription. */
export interface QueryObserverHandle<TData = unknown, TError = unknown> {
  getState(): ObserverState<TData, TError>;
  /** Resolves with `undefined` when the fetch was paused for being offline. */
  refetch(): Promise<TData | undefined>;
  setOptions(options: QueryOptions<TData, TError, unknown>): void;
  unsubscribe(): void;
}

/**
 * Binds listeners to a query, handling everything that depends on *being
 * watched*: refetch on mount, on focus, on reconnect and on an interval, plus
 * placeholder and previous-data continuity when the key changes.
 *
 * Construction is deliberately side-effect free — nothing is fetched and
 * nothing is attached until the first subscriber arrives. React renders can
 * run twice, and a constructor that fetched would fetch twice with it.
 */
type Options<TData, TError> = QueryOptions<TData, TError, unknown>;

export class QueryObserver<TData = unknown, TError = unknown> {
  #options: Options<TData, TError>;
  #query: Query<TData, TError>;
  readonly #resolve: (options: Options<TData, TError>) => Query<TData, TError>;
  readonly #merge: (options: Options<TData, TError>) => Options<TData, TError>;

  readonly #listeners = new Listeners<[ObserverState<TData, TError>]>();

  /**
   * The published state, cached.
   *
   * `useSyncExternalStore` compares snapshots by identity and loops forever if
   * a new object comes back every call, so this is recomputed only when the
   * underlying state actually changes.
   */
  #view: ObserverState<TData, TError>;

  #unsubscribeQuery: (() => void) | undefined;
  #unsubscribeFocus: (() => void) | undefined;
  #unsubscribeOnline: (() => void) | undefined;
  #intervalTimer: ReturnType<typeof setInterval> | undefined;

  /** Data from the previously observed key, for `keepPreviousData`. */
  #previousData: TData | undefined;

  /**
   * @param resolve Finds or creates the query for a set of (merged) options.
   * @param merge Layers client and key-prefix defaults under caller options.
   *   Applied on every `setOptions` too, so a re-render that passes only the
   *   caller's options cannot strip the defaults the observer started with.
   */
  constructor(
    options: Options<TData, TError>,
    resolve: (options: Options<TData, TError>) => Query<TData, TError>,
    merge: (options: Options<TData, TError>) => Options<TData, TError> = (o) => o,
  ) {
    this.#merge = merge;
    this.#options = merge(options);
    this.#resolve = resolve;
    this.#query = resolve(this.#options);
    this.#view = this.#computeView();
  }

  /** The current published state. Stable between changes. */
  getState(): ObserverState<TData, TError> {
    return this.#view;
  }

  /** Attaches a listener, activating the observer on the first one. */
  subscribe(listener: (state: ObserverState<TData, TError>) => void): () => void {
    const remove = this.#listeners.add(listener);
    if (this.#listeners.size === 1) this.#activate();

    return () => {
      remove();
      if (this.#listeners.size === 0) this.#deactivate();
    };
  }

  #activate(): void {
    this.#unsubscribeQuery = this.#query.subscribe(() => this.#publish());

    if (this.#options.refetchOnWindowFocus !== false) {
      this.#unsubscribeFocus = focusManager.subscribe(() => {
        if (focusManager.value && this.#query.isStale()) void this.#refetchQuietly();
      });
    }

    if (this.#options.refetchOnReconnect !== false) {
      this.#unsubscribeOnline = onlineManager.subscribe(() => {
        if (onlineManager.value && this.#query.isStale()) void this.#refetchQuietly();
      });
    }

    this.#startInterval();

    if (this.#options.refetchOnMount !== false && this.#query.isStale()) {
      void this.#refetchQuietly();
    }

    this.#publish();
  }

  #deactivate(): void {
    this.#unsubscribeQuery?.();
    this.#unsubscribeFocus?.();
    this.#unsubscribeOnline?.();
    this.#stopInterval();
    this.#unsubscribeQuery = undefined;
    this.#unsubscribeFocus = undefined;
    this.#unsubscribeOnline = undefined;
  }

  #startInterval(): void {
    const interval = this.#options.refetchInterval;
    if (!interval || interval <= 0) return;

    this.#intervalTimer = unref(
      setInterval(() => {
        // Polling a backgrounded tab wastes the user's battery and quota.
        if (focusManager.value && onlineManager.value) void this.#refetchQuietly();
      }, interval),
    );
  }

  #stopInterval(): void {
    if (this.#intervalTimer !== undefined) {
      clearInterval(this.#intervalTimer);
      this.#intervalTimer = undefined;
    }
  }

  /** True when automatic fetching is permitted for this observer. */
  #enabled(): boolean {
    return this.#options.enabled !== false;
  }

  /** A background refetch whose rejection is reflected in state, not thrown. */
  async #refetchQuietly(): Promise<void> {
    // Checked here rather than at each call site, so no automatic trigger —
    // focus, reconnect, interval or mount — can fetch a disabled query.
    if (!this.#enabled()) return;

    try {
      await this.#query.fetch(this.#options);
    } catch {
      // The error is already on the query state; nothing here should throw.
    }
  }

  /** Applies `select` and placeholder rules to the raw query state. */
  #computeView(): ObserverState<TData, TError> {
    const state = this.#query.state;
    let data = state.data;
    let isPlaceholder = false;

    if (data === undefined) {
      if (this.#options.keepPreviousData && this.#previousData !== undefined) {
        data = this.#previousData;
        isPlaceholder = true;
      } else if (this.#options.placeholderData !== undefined) {
        const placeholder = this.#options.placeholderData;
        data =
          typeof placeholder === "function"
            ? (placeholder as (previous: TData | undefined) => TData | undefined)(this.#previousData)
            : placeholder;
        isPlaceholder = data !== undefined;
      }
    }

    const selected =
      this.#options.select && data !== undefined ? (this.#options.select(data) as TData) : data;

    return { ...state, data: selected, isPlaceholder };
  }

  /**
   * Recomputes the published state and notifies only if it actually changed.
   *
   * Deep-equality lets `setOptions` be called on every render — which is what
   * makes a changed `select`, `refetchInterval` or any other option take
   * effect — without a render loop. A `select` that returns a fresh array each
   * call compares equal, so it does not churn either.
   */
  #publish(): void {
    if (this.#query.state.data !== undefined) this.#previousData = this.#query.state.data;

    const merged = replaceEqualDeep(this.#view, this.#computeView());
    if (merged === this.#view) return;

    this.#view = merged;
    this.#listeners.emit(merged);
  }

  /** Forces a fetch that supersedes anything already in flight. */
  refetch(): Promise<TData | undefined> {
    return this.#query.refetch(this.#options);
  }

  /**
   * Swaps options, re-pointing at a different query when the key changes.
   *
   * Keeping the previous data around here is what makes paginated lists stop
   * flashing empty between pages.
   */
  setOptions(next: Options<TData, TError>): void {
    const options = this.#merge(next);
    const keyChanged = hashKey(options.queryKey) !== this.#query.hash;
    const intervalChanged = options.refetchInterval !== this.#options.refetchInterval;
    const wasDisabled = !this.#enabled();
    const wasActive = this.#listeners.size > 0;
    this.#options = options;

    if (keyChanged) {
      if (this.#query.state.data !== undefined) this.#previousData = this.#query.state.data;
      if (wasActive) this.#deactivate();
      this.#query = this.#resolve(options);
      if (wasActive) this.#activate();
      else this.#view = this.#computeView();
      return;
    }

    if (wasActive && intervalChanged) {
      this.#stopInterval();
      this.#startInterval();
    }

    // Enabling a query is a request to run it — the dependent-query pattern,
    // where `enabled` waits on some other value, depends on this.
    if (wasActive && wasDisabled && this.#enabled() && this.#query.isStale()) {
      void this.#refetchQuietly();
    }

    this.#publish();
  }

  /** Detaches everything. */
  destroy(): void {
    this.#listeners.clear();
    this.#deactivate();
  }

  /** The handle shape returned by `client.observe()`. */
  handle(): QueryObserverHandle<TData, TError> {
    return {
      getState: () => this.getState(),
      refetch: () => this.refetch(),
      setOptions: (options) => this.setOptions(options),
      unsubscribe: () => this.destroy(),
    };
  }
}

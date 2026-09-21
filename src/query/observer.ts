import { focusManager, onlineManager } from "./focus.js";
import { hashKey } from "./keys.js";
import type { Query } from "./query.js";
import type { QueryOptions, QueryState } from "./types.js";
import { unref } from "../core/timer.js";

/** The state an observer publishes, after `select` and placeholder handling. */
export interface ObserverState<TData = unknown, TError = unknown>
  extends Omit<QueryState<TData, TError>, "data"> {
  data: TData | undefined;
}

/** Controls returned alongside a subscription. */
export interface QueryObserverHandle<TData = unknown, TError = unknown> {
  /** Current published state. */
  getState(): ObserverState<TData, TError>;
  /** Forces a fetch regardless of staleness. */
  refetch(): Promise<TData>;
  /** Swaps options, including the key, without resubscribing. */
  setOptions(options: QueryOptions<TData, TError, unknown>): void;
  /** Stops observing and releases timers. */
  unsubscribe(): void;
}

/**
 * Binds a listener to a query, handling everything that depends on *being
 * watched*: refetch on mount, on focus, on reconnect and on an interval, plus
 * placeholder and previous-data continuity when the key changes.
 */
export class QueryObserver<TData = unknown, TError = unknown> {
  #options: QueryOptions<TData, TError, unknown>;
  #query: Query<TData, TError>;
  #listener: (state: ObserverState<TData, TError>) => void;
  #resolve: (options: QueryOptions<TData, TError, unknown>) => Query<TData, TError>;

  #unsubscribeQuery: (() => void) | undefined;
  #unsubscribeFocus: (() => void) | undefined;
  #unsubscribeOnline: (() => void) | undefined;
  #intervalTimer: ReturnType<typeof setInterval> | undefined;

  /** Data from the previously observed key, for `keepPreviousData`. */
  #previousData: TData | undefined;
  #active = true;

  constructor(
    options: QueryOptions<TData, TError, unknown>,
    resolve: (options: QueryOptions<TData, TError, unknown>) => Query<TData, TError>,
    listener: (state: ObserverState<TData, TError>) => void,
  ) {
    this.#options = options;
    this.#resolve = resolve;
    this.#listener = listener;
    this.#query = resolve(options);

    this.#attach();
    this.#onMount();
  }

  #attach(): void {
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
  }

  #detach(): void {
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

    this.#intervalTimer = unref(setInterval(() => {
      // Polling a backgrounded tab wastes the user's battery and quota.
      if (focusManager.value && onlineManager.value) void this.#refetchQuietly();
    }, interval));
  }

  #stopInterval(): void {
    if (this.#intervalTimer !== undefined) {
      clearInterval(this.#intervalTimer);
      this.#intervalTimer = undefined;
    }
  }

  #onMount(): void {
    if (this.#options.enabled === false) {
      this.#publish();
      return;
    }

    if (this.#options.refetchOnMount !== false && this.#query.isStale()) {
      void this.#refetchQuietly();
    }
    this.#publish();
  }

  /** A background refetch whose rejection is reflected in state, not thrown. */
  async #refetchQuietly(): Promise<void> {
    try {
      await this.#query.fetch(this.#options);
    } catch {
      // The error is already on the query state; nothing here should throw.
    }
  }

  /** Applies `select` and placeholder rules to the raw query state. */
  #view(): ObserverState<TData, TError> {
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
      this.#options.select && data !== undefined
        ? (this.#options.select(data) as TData)
        : data;

    return {
      ...state,
      data: selected,
      isPlaceholder,
      // Placeholder content is never "loaded" data.
      status: isPlaceholder && state.status === "pending" ? "pending" : state.status,
    };
  }

  #publish(): void {
    if (!this.#active) return;
    const view = this.#view();
    if (this.#query.state.data !== undefined) this.#previousData = this.#query.state.data;
    this.#listener(view);
  }

  handle(): QueryObserverHandle<TData, TError> {
    return {
      getState: () => this.#view(),
      refetch: () => this.#query.fetch(this.#options),
      setOptions: (options) => this.setOptions(options),
      unsubscribe: () => this.unsubscribe(),
    };
  }

  /**
   * Swaps options, re-pointing at a different query when the key changes.
   *
   * Keeping the previous data around here is what makes paginated lists stop
   * flashing empty between pages.
   */
  setOptions(options: QueryOptions<TData, TError, unknown>): void {
    const keyChanged = hashKey(options.queryKey) !== this.#query.hash;
    this.#options = options;

    if (keyChanged) {
      if (this.#query.state.data !== undefined) this.#previousData = this.#query.state.data;
      this.#detach();
      this.#query = this.#resolve(options);
      this.#attach();
      this.#onMount();
      return;
    }

    this.#stopInterval();
    this.#startInterval();
    this.#publish();
  }

  unsubscribe(): void {
    this.#active = false;
    this.#detach();
  }
}

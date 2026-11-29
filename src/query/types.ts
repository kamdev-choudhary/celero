import type { QueryKey } from "./keys.js";
import type { RetryPolicy } from "./retry.js";

/** Whether a query has data yet. */
export type QueryStatus = "pending" | "success" | "error";

/** What a query is doing right now, independent of whether it has data. */
export type FetchStatus = "idle" | "fetching" | "paused";

/** Context handed to a query function. */
export interface QueryFunctionContext<TPageParam = unknown> {
  /** The key this query was registered under. */
  queryKey: QueryKey;
  /** Aborts when the query is cancelled or superseded. Pass it to your client. */
  signal: AbortSignal;
  /** The cursor for this page, on infinite queries. */
  pageParam: TPageParam;
  /** Which direction an infinite query is loading. */
  direction: "forward" | "backward";
}

/** Fetches the data for a query. */
export type QueryFunction<TData = unknown, TPageParam = unknown> = (
  context: QueryFunctionContext<TPageParam>,
) => TData | Promise<TData>;

/** The observable state of a single query. */
export interface QueryState<TData = unknown, TError = unknown> {
  status: QueryStatus;
  fetchStatus: FetchStatus;
  data: TData | undefined;
  error: TError | undefined;
  /** Epoch ms when data last arrived, or 0. */
  dataUpdatedAt: number;
  /** Epoch ms when the last error arrived, or 0. */
  errorUpdatedAt: number;
  /** Consecutive failed attempts for the current fetch. */
  failureCount: number;
  /** True when `status === "success"`. */
  isSuccess: boolean;
  /** True when `status === "error"`. */
  isError: boolean;
  /** True when `status === "pending"` — no data and no error yet. */
  isPending: boolean;
  /** True while data is older than `staleTime`. */
  isStale: boolean;
  /** True while a fetch is in flight. */
  isFetching: boolean;
  /** True on the first load, before any data exists. */
  isLoading: boolean;
  /** True when data exists and a background refresh is running. */
  isRefetching: boolean;
  /** True when the current data came from `placeholderData`. */
  isPlaceholder: boolean;
}

/**
 * How a query behaves when the network is unavailable.
 *
 * - `"online"` (default) does not start while offline — a query pauses, a
 *   mutation is queued — and a retry that comes due offline waits for the
 *   network rather than burning the retry budget.
 * - `"offlineFirst"` always makes the first attempt, because a service worker
 *   or the HTTP cache may answer it. If that attempt fails while offline,
 *   retries pause until the network returns, exactly as in `"online"`.
 * - `"always"` ignores connectivity entirely, for functions that never touch
 *   the network.
 */
export type NetworkMode = "online" | "always" | "offlineFirst";

/** Options shared by queries. */
export interface QueryOptions<TData = unknown, TError = unknown, TPageParam = unknown>
  extends RetryPolicy<TError> {
  queryKey: QueryKey;
  queryFn: QueryFunction<TData, TPageParam>;

  /** How long data stays fresh, in ms. Defaults to `0` — immediately stale. */
  staleTime?: number;

  /**
   * How long an unobserved query is kept before collection, in ms.
   * Defaults to `300_000` (5 minutes).
   */
  gcTime?: number;

  /** Skips fetching while false. Defaults to `true`. */
  enabled?: boolean;

  /** Refetch on an interval while observed, in ms. */
  refetchInterval?: number | false;

  /** Refetch when the window regains focus. Defaults to `true`. */
  refetchOnWindowFocus?: boolean;

  /** Refetch when the network comes back. Defaults to `true`. */
  refetchOnReconnect?: boolean;

  /** Refetch when a new observer subscribes and the data is stale. Defaults to `true`. */
  refetchOnMount?: boolean;

  /** Shown while the first real data loads. Never written to the cache. */
  placeholderData?: TData | ((previous: TData | undefined) => TData | undefined);

  /** Keeps the previous key's data visible while a new key loads. */
  keepPreviousData?: boolean;

  /** Narrows or reshapes data before it reaches observers. */
  select?: (data: TData) => unknown;

  /** Initial data, treated as already fetched. */
  initialData?: TData | (() => TData);

  /** When `initialData` was obtained, as epoch ms. */
  initialDataUpdatedAt?: number;

  /** How to behave while offline. Defaults to `"online"`. */
  networkMode?: NetworkMode;

  /**
   * Reuse previous object references for unchanged data, so `===` comparisons
   * and memoized components survive a refetch. Defaults to `true`.
   */
  structuralSharing?: boolean;

  /** Arbitrary data attached to the query, for logging and devtools. */
  meta?: Record<string, unknown>;
}

/** The subset of infinite-query options the paging helpers need. */
export type PagingOptions<TData = unknown, TPageParam = unknown> = Pick<
  InfiniteQueryOptions<TData, unknown, TPageParam>,
  "queryFn" | "initialPageParam" | "getNextPageParam" | "getPreviousPageParam" | "maxPages"
>;

/** Options for an infinite query. */
export interface InfiniteQueryOptions<TData = unknown, TError = unknown, TPageParam = unknown>
  extends Omit<QueryOptions<TData, TError, TPageParam>, "select"> {
  /** The cursor for the first page. */
  initialPageParam: TPageParam;

  /** Returns the next cursor, or `null`/`undefined` when there are no more pages. */
  getNextPageParam: (
    lastPage: TData,
    allPages: TData[],
    lastPageParam: TPageParam,
  ) => TPageParam | null | undefined;

  /** Returns the previous cursor, for bidirectional lists. */
  getPreviousPageParam?: (
    firstPage: TData,
    allPages: TData[],
    firstPageParam: TPageParam,
  ) => TPageParam | null | undefined;

  /** Caps how many pages are retained. Older pages are dropped. */
  maxPages?: number;

  select?: (data: InfiniteData<TData, TPageParam>) => unknown;
}

/** The accumulated pages of an infinite query. */
export interface InfiniteData<TData = unknown, TPageParam = unknown> {
  pages: TData[];
  pageParams: TPageParam[];
}

/** Narrows which queries an operation applies to. */
export interface QueryFilters {
  /** Matches any key beginning with this prefix. */
  queryKey?: QueryKey;
  /** Requires an exact key match instead of a prefix match. */
  exact?: boolean;
  /** Restricts to queries with or without observers. */
  type?: "active" | "inactive" | "all";
  /** Restricts to stale or fresh queries. */
  stale?: boolean;
  /** Arbitrary extra test. */
  predicate?: (query: { queryKey: QueryKey; state: QueryState }) => boolean;
}

/** The observable state of a mutation. */
export interface MutationState<TData = unknown, TError = unknown, TVariables = unknown> {
  status: "idle" | "pending" | "success" | "error";
  data: TData | undefined;
  error: TError | undefined;
  variables: TVariables | undefined;
  submittedAt: number;
  /** True when `status === "idle"` — never run, or reset. */
  isIdle: boolean;
  isPending: boolean;
  /** True when `status === "success"`. */
  isSuccess: boolean;
  /** True when `status === "error"`. */
  isError: boolean;
  /** True while the mutation is queued waiting for connectivity. */
  isPaused: boolean;
}

/** Options for a mutation. */
export interface MutationOptions<
  TData = unknown,
  TError = unknown,
  TVariables = unknown,
  TContext = unknown,
> extends RetryPolicy<TError> {
  mutationFn: (variables: TVariables, context: { signal: AbortSignal }) => TData | Promise<TData>;

  /**
   * Runs before the mutation. Return a context value to pass to the later
   * callbacks — the usual place to apply an optimistic update and capture what
   * to roll back to.
   */
  onMutate?: (variables: TVariables) => TContext | Promise<TContext>;

  onSuccess?: (data: TData, variables: TVariables, context: TContext | undefined) => unknown;

  /** The usual place to roll back an optimistic update. */
  onError?: (error: TError, variables: TVariables, context: TContext | undefined) => unknown;

  onSettled?: (
    data: TData | undefined,
    error: TError | undefined,
    variables: TVariables,
    context: TContext | undefined,
  ) => unknown;

  /** How to behave while offline. Defaults to `"online"`, which pauses. */
  networkMode?: NetworkMode;

  /** Arbitrary data attached to the mutation, for logging and devtools. */
  meta?: Record<string, unknown>;
}

/** Persists the query cache across reloads. */
export interface QueryPersister {
  load(): PersistedCache | undefined | Promise<PersistedCache | undefined>;
  save(cache: PersistedCache): void | Promise<void>;
  remove(): void | Promise<void>;
}

/** The serializable form of the cache. */
export interface PersistedCache {
  version: number;
  savedAt: number;
  entries: Array<{
    queryKey: QueryKey;
    data: unknown;
    dataUpdatedAt: number;
  }>;
}

/** Something that happened to the query cache. */
export interface QueryCacheEvent {
  type: "added" | "updated" | "removed";
  queryKey: QueryKey;
  state: QueryState;
}

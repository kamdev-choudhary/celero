/**
 * Celero Query — a framework-agnostic data layer built on Celero.
 *
 * Celero's transport cache answers "have I fetched this URL recently".
 * This answers "what does the UI know, who is watching it, and when should it
 * change" — query state, observers, mutations, pagination and persistence.
 *
 * @packageDocumentation
 */

export {
  QueryClient,
  type QueryClientOptions,
  type InfiniteQueryHandle,
} from "./client.js";
export { queryClient, configureQueryClient } from "./default.js";
export { queryOptions, infiniteQueryOptions, mutationOptions } from "./options.js";
export { notifyManager } from "./notify.js";
export { replaceEqualDeep } from "./structural.js";
export { Query } from "./query.js";
export { Mutation } from "./mutation.js";
export { QueryObserver, type ObserverState, type QueryObserverHandle } from "./observer.js";

export { hashKey, matchesPrefix, type QueryKey } from "./keys.js";
export { focusManager, onlineManager, isFocused, isOnline, waitForOnline } from "./focus.js";
export { storagePersister, type SyncStorage } from "./persist.js";

export {
  NO_MORE_PAGES,
  addPage,
  hasNextPage,
  hasPreviousPage,
  nextPageParam,
  previousPageParam,
} from "./infinite.js";

export {
  shouldRetry,
  retryDelay,
  withRetry,
  type RetryNetworkOptions,
  type RetryPolicy,
} from "./retry.js";

export type {
  FetchStatus,
  NetworkMode,
  QueryCacheEvent,
  InfiniteData,
  InfiniteQueryOptions,
  MutationOptions,
  MutationState,
  PagingOptions,
  PersistedCache,
  QueryFilters,
  QueryFunction,
  QueryFunctionContext,
  QueryOptions,
  QueryPersister,
  QueryState,
  QueryStatus,
} from "./types.js";

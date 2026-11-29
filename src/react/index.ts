/**
 * React bindings for Celero Query.
 *
 * Every hook is built on `useSyncExternalStore`, so they behave correctly
 * under concurrent rendering. React is a peer dependency; nothing here is
 * pulled in unless you import from `celero/react`.
 *
 * @packageDocumentation
 */

export { QueryClientProvider, useQueryClient, type QueryClientProviderProps } from "./context.js";
export { useQuery, type UseQueryOptions, type UseQueryResult } from "./useQuery.js";
export {
  useSuspenseQuery,
  type UseSuspenseQueryOptions,
  type UseSuspenseQueryResult,
} from "./useSuspenseQuery.js";
export {
  useMutation,
  type UseMutationOptions,
  type UseMutationResult,
} from "./useMutation.js";
export {
  useInfiniteQuery,
  type UseInfiniteQueryOptions,
  type UseInfiniteQueryResult,
} from "./useInfiniteQuery.js";
export { useIsFetching, useIsMutating } from "./useStatus.js";

// Re-exported so a React app rarely needs a second import path.
export {
  QueryClient,
  queryClient,
  configureQueryClient,
  queryOptions,
  infiniteQueryOptions,
  mutationOptions,
} from "../query/index.js";

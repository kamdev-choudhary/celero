import { useEffect, useMemo } from "react";
import type { InfiniteQueryHandle, QueryClient } from "../query/client.js";
import { hashKey } from "../query/keys.js";
import type { InfiniteData, InfiniteQueryOptions, QueryState } from "../query/types.js";
import { useQueryClient } from "./context.js";
import { useStore } from "./store.js";

/** What `useInfiniteQuery` returns. */
export interface UseInfiniteQueryResult<TData = unknown, TPageParam = unknown>
  extends Omit<QueryState<InfiniteData<TData, TPageParam>>, "data"> {
  data: InfiniteData<TData, TPageParam> | undefined;
  /** Loaded pages, or an empty array. */
  pages: TData[];
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  fetchNextPage: () => Promise<InfiniteData<TData, TPageParam>>;
  fetchPreviousPage: () => Promise<InfiniteData<TData, TPageParam>>;
  refetch: () => Promise<InfiniteData<TData, TPageParam>>;
}

export type UseInfiniteQueryOptions<
  TData = unknown,
  TError = unknown,
  TPageParam = unknown,
> = InfiniteQueryOptions<TData, TError, TPageParam> & { client?: QueryClient };

/**
 * Subscribes a component to a paginated resource.
 *
 * @example
 * ```tsx
 * const { pages, fetchNextPage, hasNextPage, isFetching } = useInfiniteQuery(feedOptions);
 * ```
 */
export function useInfiniteQuery<TData = unknown, TError = unknown, TPageParam = unknown>(
  options: UseInfiniteQueryOptions<TData, TError, TPageParam>,
): UseInfiniteQueryResult<TData, TPageParam> {
  const client = useQueryClient(options.client);

  // The handle binds its options at creation, so a changed key needs a new
  // one — otherwise the hook keeps paging the resource it started with.
  const keyHash = hashKey(options.queryKey);
  const handle = useMemo<InfiniteQueryHandle<TData, TPageParam>>(
    () => client.infiniteQuery(options),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content
    [client, keyHash],
  );

  // The query state object is replaced on every change, so its identity is a
  // valid snapshot for `useSyncExternalStore`.
  const state = useStore(
    (onChange) => handle.subscribe(onChange),
    () => handle.getState(),
    [handle],
  );

  // Stable per handle, so they are safe in dependency arrays.
  const actions = useMemo(
    () => ({
      fetchNextPage: () => handle.fetchNextPage(),
      fetchPreviousPage: () => handle.fetchPreviousPage(),
      refetch: () => handle.refetch(),
    }),
    [handle],
  );

  // Load the first page once mounted, not during render.
  useEffect(() => {
    if (options.enabled === false) return;
    void handle.fetch().catch(() => undefined);
  }, [handle, options.enabled]);

  return {
    ...state,
    data: handle.data,
    pages: handle.pages,
    hasNextPage: handle.hasNextPage,
    hasPreviousPage: handle.hasPreviousPage,
    ...actions,
  };
}

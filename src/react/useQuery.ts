import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { QueryClient } from "../query/client.js";
import type { QueryObserver, ObserverState } from "../query/observer.js";
import type { QueryOptions } from "../query/types.js";
import { useQueryClient } from "./context.js";

/** What `useQuery` returns. */
export interface UseQueryResult<
  TData = unknown,
  TError = unknown,
> extends ObserverState<TData, TError> {
  /**
   * Forces a fetch, ignoring staleness.
   *
   * Resolves with `undefined` when the fetch was paused for being offline.
   */
  refetch: () => Promise<TData | undefined>;
}

/** Options accepted by `useQuery`, plus an optional explicit client. */
export type UseQueryOptions<TData = unknown, TError = unknown> = QueryOptions<
  TData,
  TError,
  unknown
> & { client?: QueryClient };

/**
 * Subscribes a component to a query.
 *
 * Built on `useSyncExternalStore`, so it is correct under concurrent
 * rendering: the observer caches its snapshot, and nothing is fetched until
 * the subscription is committed.
 *
 * @example
 * ```tsx
 * const { data, isPending, error } = useQuery(userQuery(id));
 * ```
 */
export function useQuery<TData = unknown, TError = unknown>(
  options: UseQueryOptions<TData, TError>,
): UseQueryResult<TData, TError> {
  const client = useQueryClient(options.client);

  // One observer per mounted hook: the initializer runs once, so a re-render
  // never makes another. Creating it is side-effect free; subscribing is what
  // activates it.
  const [observer] = useState<QueryObserver<TData, TError>>(() =>
    client.watchQuery<TData, TError>(options),
  );

  // Applied after every commit, not only on a key change: `select`,
  // `refetchInterval`, `enabled` and the rest must take effect too. The
  // observer notifies only when the published state actually changes, so
  // running this every render cannot loop.
  useEffect(() => {
    observer.setOptions(options);
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => observer.subscribe(() => onStoreChange()),
    [observer],
  );
  const getSnapshot = useCallback(() => observer.getState(), [observer]);

  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const refetch = useCallback(() => observer.refetch(), [observer]);

  // Tear the observer down for good when the component unmounts.
  useEffect(() => () => observer.destroy(), [observer]);

  return { ...state, refetch };
}

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { QueryClient } from "../query/client.js";
import { hashKey } from "../query/keys.js";
import type { QueryObserver, ObserverState } from "../query/observer.js";
import type { QueryOptions } from "../query/types.js";
import { useQueryClient } from "./context.js";

/** What `useQuery` returns. */
export interface UseQueryResult<
  TData = unknown,
  TError = unknown,
> extends ObserverState<TData, TError> {
  /** Forces a fetch, ignoring staleness. */
  refetch: () => Promise<TData>;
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

  // One observer per mounted hook, created lazily so a re-render never makes
  // another. Creating it is side-effect free; subscribing is what activates it.
  const observerRef = useRef<QueryObserver<TData, TError> | null>(null);
  observerRef.current ??= client.watchQuery<TData, TError>(options);
  const observer = observerRef.current;

  // Re-point at a new key, or pick up changed options, after commit.
  const optionsKey = hashKey([
    options.queryKey,
    options.enabled,
    options.staleTime,
  ]);
  const latestOptions = useRef(options);
  latestOptions.current = options;

  useEffect(() => {
    observer.setOptions(latestOptions.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content
  }, [observer, optionsKey]);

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

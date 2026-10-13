import { useCallback, useSyncExternalStore } from "react";
import type { QueryClient } from "../query/client.js";
import type { QueryFilters } from "../query/types.js";
import type { QueryKey } from "../query/keys.js";
import { useQueryClient } from "./context.js";

/**
 * How many matching queries are fetching.
 *
 * The usual driver for a global loading bar.
 */
export function useIsFetching(
  filters?: QueryFilters | QueryKey,
  client?: QueryClient,
): number {
  const queryClient = useQueryClient(client);

  const subscribe = useCallback(
    (onStoreChange: () => void) => queryClient.subscribe(() => onStoreChange()),
    [queryClient],
  );
  // Filters are usually written inline, so a fresh object arrives every
  // render; comparing by content keeps the snapshot callback stable.
  const filtersKey = JSON.stringify(filters ?? null);
  const getSnapshot = useCallback(
    () => queryClient.isFetching(filters),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by content
    [queryClient, filtersKey],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** How many mutations are in flight. */
export function useIsMutating(client?: QueryClient): number {
  const queryClient = useQueryClient(client);

  // The mutation channel, not the query cache: mutations are not cache
  // entries, so query events never fire for them.
  const subscribe = useCallback(
    (onStoreChange: () => void) => queryClient.subscribeMutations(() => onStoreChange()),
    [queryClient],
  );
  const getSnapshot = useCallback(() => queryClient.isMutating(), [queryClient]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

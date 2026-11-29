import type { QueryClient } from "../query/client.js";
import type { QueryFilters } from "../query/types.js";
import type { QueryKey } from "../query/keys.js";
import { useQueryClient } from "./context.js";
import { useStore } from "./store.js";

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

  // Filters are usually written inline, so a fresh object arrives every
  // render; comparing by content keeps the store callbacks stable.
  const filtersKey = JSON.stringify(filters ?? null);

  return useStore(
    (onChange) => queryClient.subscribe(onChange),
    () => queryClient.isFetching(filters),
    [queryClient, filtersKey],
  );
}

/** How many mutations are in flight. */
export function useIsMutating(client?: QueryClient): number {
  const queryClient = useQueryClient(client);

  // The mutation channel, not the query cache: mutations are not cache
  // entries, so query events never fire for them.
  return useStore(
    (onChange) => queryClient.subscribeMutations(onChange),
    () => queryClient.isMutating(),
    [queryClient],
  );
}

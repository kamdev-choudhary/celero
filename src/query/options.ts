import type {
  InfiniteQueryOptions,
  MutationOptions,
  QueryOptions,
} from "./types.js";

/**
 * Declares reusable, fully typed query options.
 *
 * It returns its argument unchanged — the value is entirely in inference. A
 * shared definition keeps the key and the function together, so a call site
 * cannot pair the right key with the wrong fetcher:
 *
 * @example
 * ```ts
 * const userQuery = (id: string) =>
 *   queryOptions({
 *     queryKey: ["users", id],
 *     queryFn: ({ signal }) => api.get(`/users/${id}`, { signal }).then((r) => r.data),
 *     staleTime: 30_000,
 *   });
 *
 * await qc.fetchQuery(userQuery("1"));
 * qc.observe(userQuery("1"), render);
 * await qc.invalidateQueries({ queryKey: userQuery("1").queryKey });
 * ```
 */
export function queryOptions<TData, TError = unknown, TPageParam = unknown>(
  options: QueryOptions<TData, TError, TPageParam>,
): QueryOptions<TData, TError, TPageParam> {
  return options;
}

/** The {@link queryOptions} equivalent for paginated resources. */
export function infiniteQueryOptions<TData, TError = unknown, TPageParam = unknown>(
  options: InfiniteQueryOptions<TData, TError, TPageParam>,
): InfiniteQueryOptions<TData, TError, TPageParam> {
  return options;
}

/** The {@link queryOptions} equivalent for mutations. */
export function mutationOptions<TData, TError = unknown, TVariables = unknown, TContext = unknown>(
  options: MutationOptions<TData, TError, TVariables, TContext>,
): MutationOptions<TData, TError, TVariables, TContext> {
  return options;
}

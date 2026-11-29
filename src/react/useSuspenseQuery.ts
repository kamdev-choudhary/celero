import type { QueryClient } from "../query/client.js";
import { waitForOnline } from "../query/focus.js";
import { useQueryClient } from "./context.js";
import { useQuery, type UseQueryOptions, type UseQueryResult } from "./useQuery.js";

/**
 * Options accepted by `useSuspenseQuery`.
 *
 * `enabled`, `placeholderData` and `keepPreviousData` are excluded: each one
 * means "render without data", which is exactly what suspending rules out.
 */
export type UseSuspenseQueryOptions<TData = unknown, TError = unknown> = Omit<
  UseQueryOptions<TData, TError>,
  "enabled" | "placeholderData" | "keepPreviousData"
>;

/**
 * The shortest `staleTime` a suspense query runs with.
 *
 * A suspended component mounts only after its fetch resolves, and with the
 * usual `staleTime: 0` that data is already stale by then — so mounting would
 * immediately fetch it a second time. One second covers the gap between the
 * fetch settling and the component committing.
 */
const MIN_SUSPENSE_STALE_TIME = 1000;

/** What `useSuspenseQuery` returns: `data` is always present. */
export interface UseSuspenseQueryResult<TData = unknown, TError = unknown>
  extends Omit<UseQueryResult<TData, TError>, "data" | "status"> {
  data: TData;
  /** Never `"pending"` — the component suspends instead of rendering it. */
  status: "success" | "error";
}

/**
 * Loads a query for a suspended render.
 *
 * Settles rather than rejects: React only uses the promise as a "try again"
 * signal, and the next render reads the outcome from the cache — throwing an
 * error to the boundary if that is what happened.
 *
 * A fetch paused for being offline resolves with nothing, so rendering again
 * would just suspend again in a tight loop. Waiting for the network first
 * turns that into one wake-up when there is something to fetch.
 */
async function load(client: QueryClient, options: UseSuspenseQueryOptions<unknown, unknown>): Promise<void> {
  await client.fetchQuery(options).catch(() => undefined);
  if (client.getQueryState(options.queryKey)?.fetchStatus === "paused") {
    await waitForOnline();
    await client.fetchQuery(options).catch(() => undefined);
  }
}

/**
 * `useQuery` for React Suspense: suspends until data is available, and throws
 * a failed first load to the nearest error boundary.
 *
 * Once data is cached the component renders immediately, and stale data is
 * refreshed in the background exactly as with `useQuery` — a later failure
 * lands in `error` with the last good `data` kept, rather than tearing the
 * tree down to a boundary.
 *
 * To retry from an error boundary, reset the query in its reset handler so the
 * next render suspends on a fresh fetch instead of rethrowing the old error:
 *
 * @example
 * ```tsx
 * function User({ id }: { id: string }) {
 *   const { data } = useSuspenseQuery(userQuery(id)); // data: User
 *   return <h1>{data.name}</h1>;
 * }
 *
 * <ErrorBoundary onReset={() => qc.resetQueries({ queryKey: ["users"] })}>
 *   <Suspense fallback={<Spinner />}>
 *     <User id="1" />
 *   </Suspense>
 * </ErrorBoundary>
 * ```
 */
export function useSuspenseQuery<TData = unknown, TError = unknown>(
  options: UseSuspenseQueryOptions<TData, TError>,
): UseSuspenseQueryResult<TData, TError> {
  const client = useQueryClient(options.client);
  const staleTime = client.defaultQueryOptions(options).staleTime ?? 0;
  const effective = {
    ...options,
    enabled: true,
    staleTime: Math.max(staleTime, MIN_SUSPENSE_STALE_TIME),
  };
  // Hooks run unconditionally, before anything below can throw.
  const result = useQuery<TData, TError>(effective);

  // Keyed on status, not on `data === undefined`: a query function may
  // legitimately resolve with `undefined`, and that is still a result.
  if (result.status === "pending") {
    // Thrown, not passed to `use()`, so this works on React 18 as well as 19.
    // Repeated renders share one request: the query deduplicates its fetch.
    throw load(client, effective as UseSuspenseQueryOptions<unknown, unknown>);
  }

  if (result.status === "error" && result.data === undefined) {
    throw result.error;
  }

  return result as UseSuspenseQueryResult<TData, TError>;
}

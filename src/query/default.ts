import { QueryClient, type QueryClientOptions } from "./client.js";

/**
 * A ready-made client, so a cache does not have to be threaded through every
 * module.
 *
 * ```ts
 * import { queryClient } from "celero/query";
 * await queryClient.fetchQuery(userQuery("1"));
 * ```
 *
 * Configure it once at startup with {@link configureQueryClient}. Create your
 * own {@link QueryClient} when you need isolation — per-request caches on a
 * server, or a test that must not share state with its neighbours.
 */
export const queryClient: QueryClient = new QueryClient();

/**
 * Sets the shared client's defaults.
 *
 * Mutates the existing instance rather than replacing it, so modules that
 * already imported `queryClient` see the change.
 *
 * @example
 * ```ts
 * // app entry, once
 * configureQueryClient({
 *   queries: { staleTime: 30_000, gcTime: 600_000 },
 *   broadcast: true,
 * });
 * ```
 */
export function configureQueryClient(options: QueryClientOptions): QueryClient {
  queryClient.setDefaultOptions(options);
  return queryClient;
}

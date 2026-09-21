import { createContext, createElement, useContext, type ReactNode } from "react";
import { QueryClient } from "../query/client.js";
import { queryClient as sharedClient } from "../query/default.js";

const QueryClientContext = createContext<QueryClient | undefined>(undefined);

export interface QueryClientProviderProps {
  client: QueryClient;
  children?: ReactNode;
}

/**
 * Supplies a {@link QueryClient} to the tree below.
 *
 * Optional: without it, hooks fall back to the shared `queryClient`. Use it
 * when a tree needs its own cache — a server render per request, or a test
 * that must not share state with its neighbours.
 */
export function QueryClientProvider({ client, children }: QueryClientProviderProps) {
  return createElement(QueryClientContext.Provider, { value: client }, children);
}

/** The client from the nearest provider, or the shared one. */
export function useQueryClient(client?: QueryClient): QueryClient {
  const fromContext = useContext(QueryClientContext);
  return client ?? fromContext ?? sharedClient;
}

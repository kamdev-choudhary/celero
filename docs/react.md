# Celero React

React bindings for the [query layer](query.md).

```bash
npm install celero react
```

React is an **optional peer dependency** — nothing here is pulled in unless you
import from `celero/react`.

```tsx
import { useQuery } from "celero/react";

function User({ id }: { id: string }) {
  const { data, isPending, isError, error } = useQuery(userQuery(id));

  if (isPending) return <Spinner />;
  if (isError) return <Error message={error.message} />;
  return <h1>{data.name}</h1>;
}
```

No provider is required — hooks fall back to the shared `queryClient`.

---

## Setup

Define queries once with `queryOptions`, so a key can never be paired with the
wrong fetcher:

```ts
// api.ts
import { createClient } from "celero";
import { configureQueryClient, queryOptions } from "celero/react";

export const api = createClient({ baseURL: import.meta.env.VITE_API_URL });

configureQueryClient({ queries: { staleTime: 30_000, gcTime: 600_000 } });

export const userQuery = (id: string) =>
  queryOptions({
    queryKey: ["users", id],
    queryFn: ({ signal }) => api.get(`/users/${id}`, { signal }).then((r) => r.data),
  });
```

Add a provider only when a tree needs its own cache — a per-request server
render, or a test that must not share state:

```tsx
import { QueryClient, QueryClientProvider } from "celero/react";

const client = new QueryClient();

<QueryClientProvider client={client}>
  <App />
</QueryClientProvider>;
```

---

## `useQuery`

```tsx
const {
  data, error,
  status,              // "pending" | "success" | "error"
  fetchStatus,         // "idle" | "fetching" | "paused"
  isPending, isSuccess, isError,
  isLoading,           // first load, no data yet
  isFetching,          // any fetch in flight
  isRefetching,        // fetching while data is already present
  isStale, isPlaceholder,
  dataUpdatedAt, errorUpdatedAt, failureCount,
  refetch,
} = useQuery(userQuery(id));
```

Changing the key re-points the hook at the new query and fetches it. Add
`keepPreviousData` so a paginated list does not flash empty between pages:

```tsx
const { data, isPlaceholder } = useQuery({
  ...pageQuery(page),
  keepPreviousData: true,
});
```

Several components using the same key share one query and one request.

### Why it is built on `useSyncExternalStore`

Two details matter for correctness under concurrent rendering, and both are
handled:

- **The snapshot is cached.** `useSyncExternalStore` compares snapshots by
  identity and loops forever if a new object comes back every call, so the
  observer recomputes only when the underlying state changes.
- **Constructing an observer is side-effect free.** Nothing is fetched until
  the subscription commits, so StrictMode's double render does not double
  fetch. There is a test for exactly that.

---

## `useMutation`

```tsx
function Todo({ id }: { id: string }) {
  const qc = useQueryClient();

  const { mutate, isPending, isError, error, reset } = useMutation({
    mutationFn: (done: boolean) =>
      api.put(`/todos/${id}`, { done }).then((r) => r.data),
    onSettled: () => qc.invalidateQueries({ queryKey: ["todos", id] }),
  });

  return <button onClick={() => mutate(true)} disabled={isPending}>Done</button>;
}
```

`mutate` is fire-and-forget: a rejection lands in `error` rather than becoming
an unhandled promise, which is what an event handler almost always wants. Use
`mutateAsync` when you need to await the result:

```tsx
try {
  await mutateAsync(values);
  navigate("/done");
} catch {
  // already reflected in `error`
}
```

Mutations **do not retry by default** — replaying a write can create a second
order.

### Optimistic updates

```tsx
const { mutate } = useMutation({
  mutationFn: (done: boolean) => api.put(`/todos/${id}`, { done }).then((r) => r.data),

  onMutate: (done) => {
    qc.cancelQueries({ queryKey: ["todos", id] });
    const previous = qc.getQueryData(["todos", id]);
    qc.setQueryData(["todos", id], { id, done });   // UI updates now
    return { previous };
  },

  onError: (_error, _vars, context) => {
    qc.setQueryData(["todos", id], context.previous); // exact rollback
  },

  onSettled: () => qc.invalidateQueries({ queryKey: ["todos", id] }),
});
```

---

## `useInfiniteQuery`

```tsx
function Feed() {
  const { pages, fetchNextPage, hasNextPage, isFetching } = useInfiniteQuery({
    queryKey: ["feed"],
    queryFn: ({ pageParam, signal }) =>
      api.get("/feed", { params: { cursor: pageParam }, signal }).then((r) => r.data),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor,
  });

  return (
    <>
      {pages.flatMap((page) => page.items).map((item) => (
        <Item key={item.id} {...item} />
      ))}
      {hasNextPage && (
        <button onClick={() => void fetchNextPage()} disabled={isFetching}>
          Load more
        </button>
      )}
    </>
  );
}
```

---

## `useIsFetching` / `useIsMutating`

For a global activity indicator:

```tsx
function LoadingBar() {
  const fetching = useIsFetching();
  const mutating = useIsMutating();
  return fetching + mutating > 0 ? <Bar /> : null;
}

const userTraffic = useIsFetching({ queryKey: ["users"] });
```

---

## `useQueryClient`

```tsx
const qc = useQueryClient();

qc.invalidateQueries({ queryKey: ["users"] });
qc.setQueryData(["users", id], next);
qc.prefetchQuery(userQuery(id));   // e.g. on hover, before navigating
```

Returns the nearest provider's client, or the shared one.

---

## Not included

- **No suspense integration.** No `useSuspenseQuery`, and `throwOnError` is not
  implemented — handle errors through `isError` / `error`.
- **No devtools UI.** `queryClient.subscribe()` emits `added` / `updated` /
  `removed` events, which is the hook one would be built on.
- **No SSR helpers beyond `dehydrate` / `hydrate`** from the query layer.
- **Bindings for React only.** The framework-agnostic seam is
  `queryClient.watchQuery(options)`, which returns an inert observer you
  activate by subscribing — a Vue or Svelte binding would sit on that.

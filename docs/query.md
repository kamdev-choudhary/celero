# Celero Query

A framework-agnostic data layer built on Celero.

```bash
npm install celero
```

```ts
import { createClient } from "celero";
import { QueryClient } from "celero/query";
```

It ships as a **separate entry point**, so importing Celero alone does not pull
any of this into your bundle.

---

## Which layer does what

Celero has caching in two places, and they answer different questions.

| | Transport cache (`celero`) | Query layer (`celero/query`) |
| --- | --- | --- |
| Keyed by | method + URL + headers | your own `["users", 1]` key |
| Answers | "have I fetched this URL recently?" | "what does the UI know, and who is watching?" |
| Knows about | HTTP semantics, `ETag`, `Cache-Control` | observers, mutations, pages, optimism |
| Lives for | one process | can be persisted and shared between tabs |

Use the transport cache for HTTP correctness. Use the query layer for UI state.
They compose, and neither requires the other.

---

## Quick start

```ts
const api = createClient({ baseURL: "https://api.example.com" });
const qc = new QueryClient();

const user = await qc.fetchQuery({
  queryKey: ["users", 1],
  queryFn: ({ signal }) => api.get("/users/:id", { pathParams: { id: 1 }, signal }).then((r) => r.data),
  staleTime: 30_000,
});
```

Always thread `signal` into the request. That is what makes cancellation,
`cancelQueries` and component unmounts actually abort the network call.

---

## Query keys

Keys are arrays, hashed deterministically — `{ a: 1, b: 2 }` and
`{ b: 2, a: 1 }` are the same key, and `undefined` members are ignored so an
absent optional filter does not fork the cache.

```ts
["users"]                          // a collection
["users", 1]                       // one record
["users", { status: "active" }]    // a filtered list
```

Prefixes match, which is what makes bulk invalidation work:

```ts
await qc.invalidateQueries(["users"]); // reaches ["users", 1], ["users", 1, "posts"], …
```

---

## Fetching

| Method | Behaviour |
| --- | --- |
| `fetchQuery` | Returns cached data while fresh, otherwise fetches |
| `ensureQueryData` | Returns cached data if present at all, otherwise fetches |
| `prefetchQuery` | Warms the cache, swallowing errors |
| `refetchQuery` | Always fetches, ignoring staleness |

```ts
// Warm the cache before navigating, so the next screen renders instantly.
onHover(() => qc.prefetchQuery({ key: ["users", id], fn }));
```

Concurrent `fetchQuery` calls for the same key share one in-flight promise, so
ten components mounting together produce one request.

### Staleness and collection

```ts
{
  staleTime: 30_000,   // fresh for 30s; refetched on observation after that
  gcTime: 300_000,     // removed 5 minutes after the last observer leaves
}
```

`staleTime` controls *when data is refetched*. `gcTime` controls *when it is
forgotten*. A query with no observers is collected; one being watched never is.

---

## Observing

`observe` is the seam a framework binding sits on — a React hook is this plus
`useSyncExternalStore`.

```ts
const handle = qc.observe(
  {
    queryKey: ["users", id],
    queryFn: ({ signal }) => api.get(`/users/${id}`, { signal }).then((r) => r.data),
    staleTime: 30_000,
  },
  (state) => render(state),
);
```

The published state carries the flags you would otherwise derive by hand:

```ts
{
  status,          // "pending" | "success" | "error"
  fetchStatus,     // "idle" | "fetching" | "paused"
  data, error,
  isPending, isSuccess, isError,
  isLoading,       // first load, no data yet
  isFetching,      // any fetch in flight
  isRefetching,    // fetching while data is already present
  isStale, isPlaceholder,
  dataUpdatedAt, errorUpdatedAt, failureCount,
}

handle.refetch();
handle.setOptions({ key: ["users", otherId], fn });
handle.unsubscribe();
```

Observed queries refetch automatically:

| Option | Default | Trigger |
| --- | --- | --- |
| `refetchOnMount` | `true` | A new observer subscribes and the data is stale |
| `refetchOnWindowFocus` | `true` | The tab regains focus and the data is stale |
| `refetchOnReconnect` | `true` | The network returns and the data is stale |
| `refetchInterval` | off | A timer, paused while the tab is hidden or offline |

Polling pauses when the tab is backgrounded — polling a tab nobody is looking
at wastes the user's battery and your rate limit.

### Avoiding empty flashes

```ts
qc.observe({ key: ["page", n], fn, keepPreviousData: true }, render);
```

The previous page stays on screen while the next one loads. For a first load
with no previous data, use `placeholderData`. Neither is ever written to the
cache, and both set `isPlaceholder: true`.

`select` narrows what observers receive, without changing what is cached:

```ts
{ key: ["users"], fn, select: (users) => users.length }
```

---

## Mutations

```ts
const updateUser = qc.mutation({
  mutationFn: (patch) => api.patch(`/users/${id}`, patch).then((r) => r.data),
  onSettled: () => qc.invalidateQueries(["users", id]),
});

await updateUser.mutate({ name: "Ada" });
updateUser.getState(); // { status, data, error, isPending, … }
```

Mutations **do not retry by default** — replaying a write can create a second
order. Opt in per mutation when the endpoint is idempotent.

### Optimistic updates

`onMutate` returns a context that `onError` receives back. That pairing is what
makes a rollback exact rather than a guess:

```ts
const toggle = qc.mutation({
  mutationFn: (done) => api.put(`/todos/${id}`, { done }).then((r) => r.data),

  onMutate: (done) => {
    qc.cancelQueries(["todos", id]);           // stop an in-flight read overwriting us
    const previous = qc.getQueryData(["todos", id]);
    qc.setQueryData(["todos", id], { id, done }); // UI updates now
    return { previous };
  },

  onError: (_error, _vars, context) => {
    qc.setQueryData(["todos", id], context.previous); // exact rollback
  },

  onSettled: () => qc.invalidateQueries(["todos", id]), // server has the last word
});
```

Callbacks run in the order `onMutate` → (`onSuccess` | `onError`) → `onSettled`.

---

## Infinite queries

`infiniteQuery` captures the options once and returns a handle, so paging takes
no arguments:

```ts
const feed = qc.infiniteQuery({
  queryKey: ["feed"],
  queryFn: ({ pageParam, signal }) =>
    api.get("/feed", { params: { cursor: pageParam }, signal }).then((r) => r.data),
  initialPageParam: undefined,                 // no cursor on the first request
  getNextPageParam: (last) => last.nextCursor, // null/undefined means the end
});

await feed.fetch();            // first page
await feed.fetchNextPage();    // and the next

feed.pages;            // TData[]
feed.data;             // { pages, pageParams }
feed.hasNextPage;      // boolean
feed.hasPreviousPage;
feed.isFetching;
feed.getState();       // full QueryState

await feed.refetch();  // discard every page and start again

const unsubscribe = feed.subscribe((handle) => render(handle.pages));
```

`initialPageParam: undefined` is a real first page, not a signal that the list
is over — the end is marked by `getNextPageParam` returning `null` or
`undefined`.

Bidirectional lists add `getPreviousPageParam` and use `fetchPreviousPage()`.
`maxPages` caps how many pages are retained so a long scroll stays bounded.

---

## Invalidation and cancellation

```ts
await qc.invalidateQueries(["users"]);                   // prefix
await qc.invalidateQueries({ queryKey: ["users", 1], exact: true });
await qc.invalidateQueries({ queryKey: ["users"], type: "active" });
await qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === "draft" });

await qc.refetchQueries(["users"]);  // refetch now, watched or not
qc.cancelQueries(["users"]);         // abort in flight, keep the data
qc.removeQueries(["users"]);         // drop from the cache entirely
qc.clear();
```

`invalidateQueries` marks matches stale and refetches only the **watched** ones.
Refetching data nothing is displaying would be a wasted request; it refreshes
when something observes it again.

---

## Persistence

```ts
import { storagePersister } from "celero/query";

const qc = new QueryClient({ persister: storagePersister(localStorage) });

await qc.restore(24 * 60 * 60 * 1000); // hydrate, ignoring anything older than a day
window.addEventListener("beforeunload", () => void qc.persist());
```

Entries keep their original `dataUpdatedAt`, so anything already past its
`staleTime` refetches on first observation instead of presenting stale data as
fresh. Only successful queries are persisted. Every storage access is guarded —
private mode, blocked site data and exceeded quotas all degrade to "no
persistence" rather than throwing.

`dehydrate()` / `hydrate()` are exposed directly for SSR.

---

## Cross-tab synchronization

```ts
const qc = new QueryClient({ broadcast: true }); // or a channel name
```

`setQueryData` and `invalidateQueries` propagate to other tabs over
`BroadcastChannel`, so signing out in one tab invalidates the others. Data that
cannot be structured-cloned is skipped rather than throwing, and incoming
messages are never echoed back.

Requires `BroadcastChannel`; it is inert where that is unavailable.

---

## Retries

Queries retry 3 times with exponential backoff from 1s, capped at 30s.
Mutations do not retry.

```ts
{ retry: 5, retryDelay: (attempt) => attempt * 1000 }
{ retry: (failureCount, error) => failureCount < 3 && error.status >= 500 }
{ retry: false }
```

This is independent of Celero's transport-level `retry`. Enabling both means
retries multiply — pick one layer per concern. Transport retries suit transient
network faults; query retries suit whole-operation failures.

---

## Limitations

- **No framework bindings yet.** `observe` is designed as the hook seam, but
  React/Vue/Svelte adapters are not included.
- **No suspense integration.**
- **Cross-tab sync covers writes and invalidations**, not in-flight fetch
  deduplication between tabs.
- **Persisted data must be JSON-serializable.**
- **Retries here are independent of transport retries** — enabling both
  multiplies them.

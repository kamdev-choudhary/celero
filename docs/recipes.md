# Recipes

Patterns for real applications. Each one is self-contained.

- [A typed API layer](#a-typed-api-layer)
- [Bearer auth with token refresh](#bearer-auth-with-token-refresh)
- [Request IDs and tracing](#request-ids-and-tracing)
- [Runtime validation](#runtime-validation)
- [Streaming an LLM response](#streaming-an-llm-response)
- [Caching a config endpoint](#caching-a-config-endpoint)
- [Surviving an outage](#surviving-an-outage)
- [Pagination](#pagination)
- [File upload](#file-upload)
- [Streaming a download](#streaming-a-download)
- [Cancelling stale requests](#cancelling-stale-requests)
- [Rate limits](#rate-limits)
- [Idempotent POST retries](#idempotent-post-retries)
- [Per-environment clients](#per-environment-clients)
- [Cloudflare Workers](#cloudflare-workers)
- [Logging and metrics](#logging-and-metrics)
- [Unwrapping an envelope](#unwrapping-an-envelope)
- [Testing](#testing)

---

## A typed API layer

Keep the client private and export functions. Call sites never see HTTP.

```ts
// api/client.ts
import { createClient } from "celero";

export const client = createClient({
  baseURL: process.env.API_URL!,
  timeout: 10_000,
  retry: { attempts: 3 },
  headers: { accept: "application/json" },
});

// api/users.ts
import { client } from "./client.js";

export interface User {
  id: string;
  name: string;
  email: string;
}

export async function getUser(id: string): Promise<User> {
  const { data } = await client.get<User>(`/users/${id}`);
  return data;
}

export async function listUsers(page = 1): Promise<User[]> {
  const { data } = await client.get<User[]>("/users", { params: { page } });
  return data;
}

export async function createUser(input: Omit<User, "id">): Promise<User> {
  const { data } = await client.post<User>("/users", input);
  return data;
}
```

---

## Bearer auth with token refresh

A request interceptor attaches the token; a response interceptor handles
expiry. The shared in-flight promise means a burst of 401s triggers exactly one
refresh.

```ts
import { createClient, isHttpError } from "celero";

const api = createClient({ baseURL: "https://api.example.com" });

api.interceptors.request.use((request) => {
  const token = tokenStore.get();
  if (token) request.headers["authorization"] = `Bearer ${token}`;
  return request;
});

let refreshing: Promise<string> | null = null;

api.interceptors.response.use(undefined, async (error) => {
  if (!isHttpError(error) || error.status !== 401) throw error;

  const failed = error.request;
  if (!failed || failed.meta.retried) throw error; // only ever retry once

  refreshing ??= tokenStore.refresh().finally(() => {
    refreshing = null;
  });

  let token: string;
  try {
    token = await refreshing;
  } catch {
    tokenStore.clear();
    throw error; // refresh failed — surface the original 401
  }

  return api.request(failed.url, {
    ...failed.options,
    headers: { ...failed.headers, authorization: `Bearer ${token}` },
    meta: { ...failed.meta, retried: true },
  });
});
```

The `meta.retried` flag is what stops an infinite loop: the replayed request
carries it, so a second 401 falls straight through.

---

## Request IDs and tracing

```ts
api.interceptors.request.use((request) => {
  request.headers["x-request-id"] = crypto.randomUUID();
  request.headers["traceparent"] = currentTraceparent();
  return request;
});
```

`request.attempt` is available in `onRetry` and on the response, so retried
requests are identifiable in logs:

```ts
api.interceptors.response.use((response) => {
  if (response.request.attempt > 1) {
    logger.info("succeeded after retry", {
      url: response.url,
      attempts: response.request.attempt,
    });
  }
  return response;
});
```

---

## Runtime validation

`<T>` is an assertion. When the payload is untrusted, pass a schema — any
[Standard Schema](https://standardschema.dev) library works — and get
validation *and* inference in one step.

```ts
import { z } from "zod";

const User = z.object({ id: z.string(), name: z.string(), email: z.email() });

const { data } = await api.get("/users/1", { schema: User });
//      ^? { id: string; name: string; email: string }
```

Define the schema once and reuse it as the source of truth for the type:

```ts
export const User = z.object({ id: z.string(), name: z.string() });
export type User = z.infer<typeof User>;

export async function getUser(id: string): Promise<User> {
  const { data } = await api.get("/users/:id", {
    pathParams: { id },
    schema: User,
  });
  return data;
}
```

A mismatch throws `ParseError`, so it lands in the same `catch` as any other
bad response rather than as a separate error family:

```ts
try {
  await getUser("1");
} catch (error) {
  if (isParseError(error)) {
    logger.error("API contract broken", { message: error.message });
  }
}
```

Validation runs after `transformResponse`, so unwrap first and validate the
inside:

```ts
const api = createClient({
  transformResponse: (raw) => (raw as { data: unknown }).data,
});
await api.get("/users/1", { schema: User }); // validates the unwrapped object
```

---

## Streaming an LLM response

Token streaming over SSE, the shape every major model API uses:

```ts
const { data: events } = await api.sse("/v1/chat/completions", {
  method: "POST",
  body: {
    model: "claude-sonnet-5",
    messages: [{ role: "user", content: prompt }],
    stream: true,
  },
  headers: { accept: "text/event-stream" },
});

let answer = "";
for await (const event of events) {
  if (event.data === "[DONE]") break;

  const chunk = JSON.parse(event.data) as { delta?: { text?: string } };
  const text = chunk.delta?.text;
  if (text) {
    answer += text;
    onToken(text);
  }
}
```

Cancel mid-stream by aborting; breaking out of the loop also closes it:

```ts
const controller = new AbortController();
const { data } = await api.sse("/v1/chat/completions", {
  method: "POST",
  body: { stream: true },
  signal: controller.signal,
});

stopButton.onclick = () => controller.abort();
```

Streaming a large export as NDJSON, one row at a time, without buffering:

```ts
const { data: rows } = await api.ndjson("/logs/export", { schema: LogLine });

for await (const row of rows) {
  await sink.write(row); // each row already validated
}
```

---

## Caching a config endpoint

Config and feature flags are read constantly and change rarely — the ideal
stale-while-revalidate case. Readers never wait, and the value is never more
than a few minutes old:

```ts
const api = createClient({
  baseURL: "https://api.example.com",
  responseCache: {
    ttl: 60_000,                   // fresh for a minute
    staleWhileRevalidate: 600_000, // serve stale for 10 more while refreshing
  },
});

export async function getFlags(): Promise<Flags> {
  const { data } = await api.get<Flags>("/flags");
  return data;
}
```

After a write, invalidate explicitly — nothing happens automatically:

```ts
export async function updateUser(id: string, patch: Partial<User>) {
  const { data } = await api.patch<User>("/users/:id", patch, { pathParams: { id } });
  await api.cache.invalidate(`/users/${id}`);
  return data;
}
```

Invalidate a whole collection with a predicate:

```ts
await api.cache.invalidate((key) => key.includes("/users/"));
```

Persist the cache across reloads with a custom store:

```ts
const localStorageStore: CacheStore = {
  get: (key) => {
    const raw = localStorage.getItem(`celero:${key}`);
    return raw ? (JSON.parse(raw) as CacheEntry) : undefined;
  },
  set: (key, entry) => localStorage.setItem(`celero:${key}`, JSON.stringify(entry)),
  delete: (key) => localStorage.removeItem(`celero:${key}`),
  clear: () => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("celero:")) localStorage.removeItem(key);
    }
  },
  keys: () =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith("celero:"))
      .map((key) => key.slice("celero:".length)),
};
```

Only serializable bodies survive a round trip through `JSON.stringify`, so keep
persisted caching to JSON endpoints.

---

## Surviving an outage

Retries, a breaker and a cache do different jobs, and together they degrade
gracefully instead of amplifying the failure:

```ts
const api = createClient({
  baseURL: "https://api.example.com",
  timeout: 5_000,
  retry: { attempts: 3 },   // ride out a blip
  breaker: {                // stop hammering a service that is actually down
    failureThreshold: 5,
    resetTimeout: 30_000,
    onStateChange: (state, key) => logger.warn("circuit", { state, key }),
  },
  responseCache: {          // keep serving something while it recovers
    ttl: 30_000,
    staleWhileRevalidate: 3_600_000,
  },
});
```

Without the breaker, three retries per caller multiply load on a dying service
exactly when it can least afford it. With it, the first few failures trip the
circuit and everything after fails instantly until a probe succeeds.

Fall back explicitly when the circuit is open:

```ts
import { isCircuitOpenError, isHttpError } from "celero";

async function getRecommendations(userId: string) {
  try {
    const { data } = await api.get("/recommendations", { params: { userId } });
    return data;
  } catch (error) {
    if (isCircuitOpenError(error)) return popularFallback(); // degrade, do not fail
    if (isHttpError(error) && error.status === 404) return [];
    throw error;
  }
}
```

Dedup belongs here too: during an incident, retry storms and duplicate reads
compound. Coalescing identical in-flight GETs cuts the load without any call
site changing:

```ts
const api = createClient({ baseURL: "...", dedup: true });
```

---

## Pagination

```ts
async function* paginate<T>(path: string, params: Record<string, unknown> = {}) {
  let page = 1;
  for (;;) {
    const { data } = await api.get<{ items: T[]; hasMore: boolean }>(path, {
      params: { ...params, page },
    });
    yield* data.items;
    if (!data.hasMore) return;
    page += 1;
  }
}

for await (const user of paginate<User>("/users", { active: true })) {
  console.log(user.name);
}
```

Cursor-based, following a `Link` header:

```ts
async function* followCursor<T>(start: string) {
  let url: string | undefined = start;
  while (url) {
    const response = await api.get<T[]>(url);
    yield* response.data;
    url = parseLinkHeader(response.headers.get("link"))?.next;
  }
}
```

---

## File upload

Pass `FormData` directly — Celero leaves it alone so the runtime sets the
multipart boundary.

```ts
const form = new FormData();
form.set("file", file, file.name);
form.set("description", "Q3 report");

const { data } = await api.post<{ id: string }>("/uploads", form, {
  timeout: 120_000, // uploads deserve a longer budget
});
```

Do not set `content-type` yourself; without the generated boundary the server
cannot parse the body.

---

## Streaming a download

```ts
const { data: stream, headers } = await api.get<ReadableStream>("/export.csv", {
  responseType: "stream",
  timeout: 0, // the timeout would otherwise cover the whole read
});

const total = Number(headers.get("content-length") ?? 0);
let received = 0;

for await (const chunk of stream) {
  received += chunk.length;
  if (total) onProgress(received / total);
  await sink.write(chunk);
}
```

`responseType: "stream"` does not consume `response.raw`, so the body is yours
to read.

---

## Cancelling stale requests

Typeahead: abort the previous request whenever a new keystroke arrives.

```ts
import { isCanceledError } from "celero";

let inFlight: AbortController | null = null;

async function search(query: string) {
  inFlight?.abort();
  const controller = (inFlight = new AbortController());

  try {
    const { data } = await api.get<Result[]>("/search", {
      params: { q: query },
      signal: controller.signal,
    });
    return data;
  } catch (error) {
    if (isCanceledError(error)) return null; // superseded — not a failure
    throw error;
  }
}
```

In React:

```ts
useEffect(() => {
  const controller = new AbortController();
  api
    .get<User>(`/users/${id}`, { signal: controller.signal })
    .then((r) => setUser(r.data))
    .catch((e) => {
      if (!isCanceledError(e)) setError(e);
    });
  return () => controller.abort();
}, [id]);
```

---

## Rate limits

`Retry-After` is honoured automatically, so a 429 policy is mostly about
patience:

```ts
const api = createClient({
  baseURL: "https://api.example.com",
  retry: {
    attempts: 5,
    statusCodes: [429],
    maxDelay: 60_000,     // some APIs ask for a long wait
    onRetry: ({ delay, attempt }) => {
      logger.warn(`rate limited, waiting ${Math.round(delay)}ms`, { attempt });
    },
  },
});
```

To read your remaining budget on every response:

```ts
api.interceptors.response.use((response) => {
  const remaining = response.headers.get("x-ratelimit-remaining");
  if (remaining !== null) budget.set(Number(remaining));
  return response;
});
```

---

## Idempotent POST retries

`POST` is excluded from retries by default. If your endpoint supports an
idempotency key, opt in safely:

```ts
async function createPayment(input: PaymentInput) {
  const idempotencyKey = crypto.randomUUID();

  const { data } = await api.post<Payment>("/payments", input, {
    headers: { "idempotency-key": idempotencyKey },
    retry: { attempts: 3, methods: ["POST"] },
  });
  return data;
}
```

The key must be generated **outside** the retry loop — that is what makes the
replay safe. Never enable `methods: ["POST"]` client-wide unless every `POST`
endpoint is idempotent.

---

## Per-environment clients

```ts
const base = createClient({
  baseURL: process.env.API_URL!,
  timeout: 10_000,
  retry: { attempts: 3 },
});
base.interceptors.request.use(addAuth); // register shared interceptors first

export const billing = base.extend({
  baseURL: `${process.env.API_URL}/billing`,
  retry: { attempts: 5 },     // merges with the parent policy
  headers: { "x-scope": "billing" },
});

export const analytics = base.extend({
  timeout: 30_000,
  retry: false,               // fire-and-forget; do not retry
});
```

`extend()` copies interceptors at call time, so register shared ones on the base
client before extending.

---

## Cloudflare Workers

```ts
const api = createClient({
  baseURL: "https://api.example.com",
  timeout: 5_000,
  retry: { attempts: 2 },
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const { data } = await api.get<Config>("/config", {
      fetchOptions: { cf: { cacheTtl: 300, cacheEverything: true } },
    });
    return Response.json(data);
  },
};
```

`fetchOptions` is spread into the `RequestInit`, so any runtime-specific
extension goes there.

---

## Logging and metrics

```ts
api.interceptors.request.use((request) => {
  request.meta.startedAt = performance.now();
  return request;
});

api.interceptors.response.use(
  (response) => {
    metrics.timing("http.request", performance.now() - (response.request.meta.startedAt as number), {
      status: String(response.status),
      method: response.request.method,
      attempts: String(response.request.attempt),
    });
    return response;
  },
  (error) => {
    if (isCeleroError(error)) logger.error("http.failed", error.toJSON());
    throw error;
  },
);
```

`toJSON()` gives a flat object with name, code, method, url and attempt — plus
status and body for `HttpError`.

---

## Unwrapping an envelope

For APIs that wrap everything in `{ data, meta }`:

```ts
const api = createClient({
  baseURL: "https://api.example.com",
  transformResponse: (raw) => (raw as { data: unknown }).data,
});

const { data } = await api.get<User>("/users/1"); // the inner object
```

If you need the envelope's metadata too, use a response interceptor instead so
you can stash it on `meta`.

---

## Testing

Inject `fetch` rather than patching globals:

```ts
import { createClient } from "celero";

function stubClient(...responses: Response[]) {
  let i = 0;
  const calls: Array<{ url: string; init: RequestInit }> = [];

  const client = createClient({
    baseURL: "https://api.test",
    retry: { attempts: 2, delay: 0, jitter: false }, // no real waiting
    fetch: async (url, init) => {
      calls.push({ url, init });
      return responses[Math.min(i++, responses.length - 1)]!;
    },
  });

  return { client, calls };
}

it("retries a 503 and succeeds", async () => {
  const { client, calls } = stubClient(
    new Response(null, { status: 503 }),
    Response.json({ id: 1 }),
  );

  const { data } = await client.get<{ id: number }>("/users/1");

  expect(calls).toHaveLength(2);
  expect(data).toEqual({ id: 1 });
});
```

Always set `delay: 0` and `jitter: false` in tests — otherwise retry cases wait
out real backoff and flake.

When `fetch` is not passed, the global is resolved **per request**, so a double
installed on `globalThis` after the client was created still applies.

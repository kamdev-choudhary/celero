# Recipes

Patterns for real applications. Each one is self-contained.

- [A typed API layer](#a-typed-api-layer)
- [Bearer auth with token refresh](#bearer-auth-with-token-refresh)
- [Request IDs and tracing](#request-ids-and-tracing)
- [Runtime validation](#runtime-validation)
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
import { createClient } from "@fetchflow/core";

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
import { createClient, isHttpError } from "@fetchflow/core";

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

`<T>` is an assertion. When the payload is untrusted, validate in
`transformResponse` so `response.data` is genuinely what it claims.

```ts
import { z } from "zod";

const User = z.object({ id: z.string(), name: z.string(), email: z.string() });

const { data } = await api.get("/users/1", {
  transformResponse: (raw) => User.parse(raw),
});
// data is fully validated
```

Client-wide, with a helper that keeps the types:

```ts
function validated<S extends z.ZodTypeAny>(schema: S) {
  return { transformResponse: (raw: unknown) => schema.parse(raw) as z.infer<S> };
}

const { data } = await api.get("/users/1", validated(User));
```

A validation failure throws the schema library's own error, not a
`FetchFlowError` — handle it separately if that matters.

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

Pass `FormData` directly — FetchFlow leaves it alone so the runtime sets the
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
import { isCanceledError } from "@fetchflow/core";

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
    if (isFetchFlowError(error)) logger.error("http.failed", error.toJSON());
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
import { createClient } from "@fetchflow/core";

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

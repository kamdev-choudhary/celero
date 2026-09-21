import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createClient } from "../src/client.js";
import { ParseError } from "../src/errors.js";
import { mockFetch } from "./helpers.js";

function streamResponse(body: string, contentType: string): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { headers: { "content-type": contentType } },
  );
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of source) out.push(item);
  return out;
}

describe("client.sse", () => {
  it("yields parsed events", async () => {
    const fetch = mockFetch(
      streamResponse(
        'data: {"delta":"He"}\n\ndata: {"delta":"llo"}\n\ndata: [DONE]\n\n',
        "text/event-stream",
      ),
    );
    const api = createClient({ baseURL: "https://api.test", fetch });

    const response = await api.sse("/chat");
    const events = await collect(response.data);

    expect(response.status).toBe(200);
    expect(events.map((e) => e.data)).toEqual(['{"delta":"He"}', '{"delta":"llo"}', "[DONE]"]);
  });

  it("supports breaking out of the loop early", async () => {
    const fetch = mockFetch(
      streamResponse("data: a\n\ndata: b\n\ndata: [DONE]\n\n", "text/event-stream"),
    );
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.sse("/chat");
    const seen: string[] = [];
    for await (const event of data) {
      if (event.data === "[DONE]") break;
      seen.push(event.data);
    }

    expect(seen).toEqual(["a", "b"]);
  });

  it("is never cached or deduplicated", async () => {
    const fetch = mockFetch(
      streamResponse("data: x\n\n", "text/event-stream"),
      streamResponse("data: y\n\n", "text/event-stream"),
    );
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      responseCache: 10_000,
      dedup: true,
    });

    // Two consumers cannot share one ReadableStream, so these must not merge.
    const [a, b] = await Promise.all([api.sse("/events"), api.sse("/events")]);
    const [first, second] = await Promise.all([collect(a.data), collect(b.data)]);

    expect(fetch.calls).toHaveLength(2);
    expect(first[0]!.data).toBe("x");
    expect(second[0]!.data).toBe("y");
  });
});

describe("client.ndjson", () => {
  it("yields parsed lines", async () => {
    const fetch = mockFetch(
      streamResponse('{"n":1}\n{"n":2}\n{"n":3}\n', "application/x-ndjson"),
    );
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.ndjson<{ n: number }>("/export");

    expect(await collect(data)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("validates each item against a schema", async () => {
    const Row = z.object({ n: z.number() });
    const fetch = mockFetch(streamResponse('{"n":1}\n{"n":2}\n', "application/x-ndjson"));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.ndjson("/export", { schema: Row });

    expect(await collect(data)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("fails on the item that breaks the schema, mid-stream", async () => {
    const Row = z.object({ n: z.number() });
    const fetch = mockFetch(
      streamResponse('{"n":1}\n{"n":"nope"}\n', "application/x-ndjson"),
    );
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.ndjson("/export", { schema: Row });

    const seen: unknown[] = [];
    const error = await (async () => {
      for await (const row of data) seen.push(row);
    })().catch((e: unknown) => e);

    // The valid row was delivered before the invalid one threw.
    expect(seen).toEqual([{ n: 1 }]);
    expect(error).toBeInstanceOf(ParseError);
  });
});

describe("responseType sse/ndjson via request()", () => {
  it("works through the generic request method", async () => {
    const fetch = mockFetch(streamResponse("data: hi\n\n", "text/event-stream"));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const response = await api.request<AsyncIterable<{ data: string }>>("/events", {
      responseType: "sse",
    });

    expect((await collect(response.data))[0]!.data).toBe("hi");
  });

  it("gives an empty iterable for a bodiless response", async () => {
    const fetch = mockFetch(new Response(null, { status: 204 }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.sse("/events");

    expect(await collect(data)).toEqual([]);
  });
});

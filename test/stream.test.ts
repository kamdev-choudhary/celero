import { describe, expect, it } from "vitest";
import { parseNDJSON, parseSSE } from "../src/core/stream.js";
import { ParseError } from "../src/errors.js";
import type { ResolvedRequest, ServerSentEvent } from "../src/types.js";

/** Builds a byte stream from string chunks, so tests can control boundaries. */
function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of source) out.push(item);
  return out;
}

const request = { url: "https://api.test/stream", method: "GET" } as ResolvedRequest;
const response = new Response(null);

describe("parseSSE", () => {
  it("parses a basic event", async () => {
    const events = await collect(parseSSE(streamOf("data: hello\n\n")));
    expect(events).toEqual<ServerSentEvent[]>([{ event: "message", data: "hello" }]);
  });

  it("joins multiple data lines with newlines", async () => {
    const events = await collect(parseSSE(streamOf("data: one\ndata: two\n\n")));
    expect(events[0]!.data).toBe("one\ntwo");
  });

  it("reads event, id and retry fields", async () => {
    const events = await collect(
      parseSSE(streamOf("event: ping\nid: 42\nretry: 3000\ndata: x\n\n")),
    );
    expect(events[0]).toEqual({ event: "ping", data: "x", id: "42", retry: 3000 });
  });

  it("ignores comments and keep-alives", async () => {
    const events = await collect(parseSSE(streamOf(": keep-alive\n\ndata: real\n\n")));
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toBe("real");
  });

  it("accepts a field with no space after the colon", async () => {
    const events = await collect(parseSSE(streamOf("data:tight\n\n")));
    expect(events[0]!.data).toBe("tight");
  });

  it("reassembles an event split across chunk boundaries", async () => {
    const events = await collect(parseSSE(streamOf("data: hel", "lo wor", "ld\n\n")));
    expect(events[0]!.data).toBe("hello world");
  });

  it("handles a chunk boundary mid-newline", async () => {
    const events = await collect(parseSSE(streamOf("data: a\n", "\ndata: b\n\n")));
    expect(events.map((e) => e.data)).toEqual(["a", "b"]);
  });

  it("emits a trailing event with no closing blank line", async () => {
    const events = await collect(parseSSE(streamOf("data: last")));
    expect(events).toEqual([{ event: "message", data: "last" }]);
  });

  it("handles CRLF line endings", async () => {
    const events = await collect(parseSSE(streamOf("event: x\r\ndata: y\r\n\r\n")));
    expect(events[0]).toEqual({ event: "x", data: "y" });
  });

  it("ignores a block with no data field", async () => {
    const events = await collect(parseSSE(streamOf("id: 1\n\ndata: real\n\n")));
    expect(events).toHaveLength(1);
  });

  it("decodes multi-byte characters split across chunks", async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode("data: café\n\n");
    const split = bytes.indexOf(0xc3); // the two-byte 'é'
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split + 1));
        controller.enqueue(bytes.slice(split + 1));
        controller.close();
      },
    });

    const events = await collect(parseSSE(stream));
    expect(events[0]!.data).toBe("café");
  });

  it("parses an OpenAI-style token stream", async () => {
    const events = await collect(
      parseSSE(
        streamOf(
          'data: {"delta":"He"}\n\n',
          'data: {"delta":"llo"}\n\n',
          "data: [DONE]\n\n",
        ),
      ),
    );
    expect(events.map((e) => e.data)).toEqual(['{"delta":"He"}', '{"delta":"llo"}', "[DONE]"]);
  });
});

describe("parseNDJSON", () => {
  it("parses each line as JSON", async () => {
    const items = await collect(
      parseNDJSON(streamOf('{"a":1}\n{"a":2}\n'), request, response),
    );
    expect(items).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("skips blank lines", async () => {
    const items = await collect(
      parseNDJSON(streamOf('{"a":1}\n\n\n{"a":2}\n'), request, response),
    );
    expect(items).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("reassembles a line split across chunks", async () => {
    const items = await collect(parseNDJSON(streamOf('{"a":', '1}\n'), request, response));
    expect(items).toEqual([{ a: 1 }]);
  });

  it("yields a final line with no trailing newline", async () => {
    const items = await collect(parseNDJSON(streamOf('{"a":1}'), request, response));
    expect(items).toEqual([{ a: 1 }]);
  });

  it("throws a ParseError naming the offending line", async () => {
    const error = await collect(
      parseNDJSON(streamOf('{"a":1}\nnot json\n'), request, response),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ParseError);
    expect((error as ParseError).message).toMatch(/line 2/);
  });
});

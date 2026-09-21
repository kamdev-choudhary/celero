import { ParseError } from "../errors.js";
import type { ResolvedRequest, ServerSentEvent } from "../types.js";

/** The NULL character, which an SSE `id` field may not contain. */
const NUL = String.fromCharCode(0);

/** Decodes a byte stream into string chunks, handling split multi-byte runes. */
async function* decodeText(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string, void, unknown> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // `stream: true` keeps a partial code point buffered until it completes.
      if (value) yield decoder.decode(value, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

/** Splits decoded text into lines, holding back an unterminated final line. */
async function* toLines(
  chunks: AsyncIterable<string>,
): AsyncGenerator<string, void, unknown> {
  let buffer = "";

  for await (const chunk of chunks) {
    buffer += chunk;

    let index: number;
    // Accept LF and CRLF; a lone CR is not a line terminator in either format.
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      yield line.endsWith("\r") ? line.slice(0, -1) : line;
    }
  }

  if (buffer !== "") yield buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
}

interface SSEFields {
  event: string[];
  data: string[];
  id?: string;
  retry?: number;
}

function flushEvent(fields: SSEFields): ServerSentEvent | undefined {
  // A block with no data field is a comment or a lone id; not an event.
  if (fields.data.length === 0) return undefined;

  const event: ServerSentEvent = {
    event: fields.event[0] ?? "message",
    data: fields.data.join("\n"),
  };
  if (fields.id !== undefined) event.id = fields.id;
  if (fields.retry !== undefined) event.retry = fields.retry;
  return event;
}

/**
 * Parses a Server-Sent Events stream.
 *
 * Follows the WHATWG event-stream rules: a blank line dispatches, `:` starts a
 * comment, multiple `data:` lines join with newlines, and a field may be
 * written with or without a space after the colon.
 */
export async function* parseSSE(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<ServerSentEvent, void, unknown> {
  let fields: SSEFields = { event: [], data: [] };

  for await (const line of toLines(decodeText(stream))) {
    if (line === "") {
      const event = flushEvent(fields);
      fields = { event: [], data: [] };
      if (event) yield event;
      continue;
    }

    if (line.startsWith(":")) continue; // comment / keep-alive

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    switch (field) {
      case "event":
        fields.event.push(value);
        break;
      case "data":
        fields.data.push(value);
        break;
      case "id":
        // The spec ignores an id containing NULL; everything else is kept.
        if (!value.includes(NUL)) fields.id = value;
        break;
      case "retry": {
        const retry = Number(value);
        if (Number.isFinite(retry)) fields.retry = retry;
        break;
      }
      default:
        break; // unknown fields are ignored
    }
  }

  // A stream that ends without a trailing blank line still has a last event.
  const trailing = flushEvent(fields);
  if (trailing) yield trailing;
}

/**
 * Parses newline-delimited JSON.
 *
 * Blank lines are skipped, so the trailing newline most writers emit does not
 * produce a spurious parse error.
 */
export async function* parseNDJSON<T = unknown>(
  stream: ReadableStream<Uint8Array>,
  request: ResolvedRequest,
  response: Response,
): AsyncGenerator<T, void, unknown> {
  let lineNumber = 0;

  for await (const line of toLines(decodeText(stream))) {
    lineNumber += 1;
    const trimmed = line.trim();
    if (trimmed === "") continue;

    try {
      yield JSON.parse(trimmed) as T;
    } catch (cause) {
      throw new ParseError(
        `Invalid JSON on line ${lineNumber} of NDJSON stream from ${request.url}`,
        response,
        request,
        cause,
      );
    }
  }
}

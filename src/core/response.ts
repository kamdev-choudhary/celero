import { ParseError } from "../errors.js";
import { parseNDJSON, parseSSE } from "./stream.js";
import type { ResolvedRequest, ResponseType } from "../types.js";

/** True for response types whose `data` is consumed incrementally. */
export function isStreamingType(responseType: ResponseType): boolean {
  return responseType === "stream" || responseType === "sse" || responseType === "ndjson";
}

/** Statuses that are defined to carry no body, whatever the headers claim. */
const BODYLESS_STATUSES = new Set([204, 205, 304]);

const JSON_TYPE = /^application\/(?:[\w.-]+\+)?json\b/i;
const TEXT_TYPE = /^(?:text\/|application\/(?:xml|xhtml\+xml|x-www-form-urlencoded|javascript|graphql)\b)/i;
const FORM_TYPE = /^multipart\/form-data\b/i;
const NDJSON_TYPE = /^application\/(?:x-)?ndjson\b/i;

/**
 * Picks a reader from the response headers.
 *
 * Content-type sniffing is what makes `responseType: "auto"` safe: JSON is
 * parsed, text stays text, and anything unrecognized is kept as bytes rather
 * than being mangled by a string decode.
 */
function detectResponseType(
  response: Response,
): Exclude<ResponseType, "auto" | "stream" | "sse" | "ndjson"> {
  if (BODYLESS_STATUSES.has(response.status)) return "text";

  const contentType = response.headers.get("content-type") ?? "";
  if (JSON_TYPE.test(contentType)) return "json";
  if (NDJSON_TYPE.test(contentType)) return "text";
  if (TEXT_TYPE.test(contentType)) return "text";
  if (FORM_TYPE.test(contentType)) return "formData";
  if (!contentType) return "text";

  return typeof Blob === "undefined" ? "arrayBuffer" : "blob";
}

/**
 * Reads and decodes a response body.
 *
 * Returns `undefined` for bodiless responses so `response.data` is never an
 * empty string that a caller has to special-case.
 */
export async function parseResponse(
  response: Response,
  responseType: ResponseType,
  request: ResolvedRequest,
): Promise<unknown> {
  if (responseType === "stream") return response.body;

  if (responseType === "sse" || responseType === "ndjson") {
    // A bodiless response still has to be iterable, so callers can `for await`
    // without a null check.
    const body = response.body;
    if (!body) return (async function* empty() {})();
    return responseType === "sse"
      ? parseSSE(body)
      : parseNDJSON(body, request, response);
  }

  if (BODYLESS_STATUSES.has(response.status) || response.headers.get("content-length") === "0") {
    // Drain the body so the connection can be reused, then report nothing.
    await response.arrayBuffer().catch(() => undefined);
    return undefined;
  }

  const type = responseType === "auto" ? detectResponseType(response) : responseType;

  try {
    switch (type) {
      case "json": {
        // Read as text first: a zero-length body with a JSON content type is
        // common, and `response.json()` throws on it.
        const text = await response.text();
        return text === "" ? undefined : (JSON.parse(text) as unknown);
      }
      case "text": {
        const text = await response.text();
        return text === "" ? undefined : text;
      }
      case "blob":
        return await response.blob();
      case "arrayBuffer":
        return await response.arrayBuffer();
      case "formData":
        return await response.formData();
      default:
        return await response.text();
    }
  } catch (cause) {
    throw new ParseError(
      `Failed to parse response from ${request.url} as ${type}`,
      response,
      request,
      cause,
    );
  }
}

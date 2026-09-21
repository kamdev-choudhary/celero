import { ParseError } from "../errors.js";
import type { ResolvedRequest, StandardSchemaV1 } from "../types.js";

function formatPath(
  path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined,
): string {
  if (!path || path.length === 0) return "(root)";
  return path
    .map((segment) =>
      typeof segment === "object" && segment !== null && "key" in segment
        ? String(segment.key)
        : String(segment),
    )
    .join(".");
}

/**
 * Validates a decoded body against a Standard Schema.
 *
 * Standard Schema is the shared interface behind Zod, Valibot and ArkType, so
 * this works with any of them without the library depending on one. A failure
 * throws {@link ParseError}, keeping "the response was not what we expected"
 * a single catchable category.
 */
export async function validateWithSchema<Output>(
  schema: StandardSchemaV1<unknown, Output>,
  data: unknown,
  response: Response,
  request: ResolvedRequest,
): Promise<Output> {
  const result = await schema["~standard"].validate(data);

  if (result.issues) {
    const detail = result.issues
      .slice(0, 5)
      .map((issue) => `${formatPath(issue.path)}: ${issue.message}`)
      .join("; ");
    const more = result.issues.length > 5 ? ` (+${result.issues.length - 5} more)` : "";

    throw new ParseError(
      `Response from ${request.url} failed schema validation — ${detail}${more}`,
      response,
      request,
    );
  }

  return result.value;
}

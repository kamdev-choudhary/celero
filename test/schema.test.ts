import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { createClient } from "../src/client.js";
import { ParseError } from "../src/errors.js";
import type { StandardSchemaV1 } from "../src/types.js";
import { jsonResponse, mockFetch } from "./helpers.js";

const User = z.object({
  id: z.number(),
  name: z.string(),
  email: z.email(),
});

describe("schema validation with zod", () => {
  it("validates and returns the parsed body", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1, name: "Ada", email: "ada@example.com" }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.get("/users/1", { schema: User });

    expect(data).toEqual({ id: 1, name: "Ada", email: "ada@example.com" });
  });

  it("infers the response type from the schema", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1, name: "Ada", email: "ada@example.com" }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.get("/users/1", { schema: User });

    // No type argument was supplied; the type comes from the schema alone.
    expectTypeOf(data).toEqualTypeOf<{ id: number; name: string; email: string }>();
  });

  it("throws a ParseError naming the offending field", async () => {
    const fetch = mockFetch(jsonResponse({ id: "not-a-number", name: "Ada", email: "x" }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const error = await api.get("/users/1", { schema: User }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ParseError);
    expect((error as ParseError).message).toMatch(/failed schema validation/);
    expect((error as ParseError).message).toMatch(/id/);
  });

  it("applies the schema after transformResponse", async () => {
    const fetch = mockFetch(
      jsonResponse({ data: { id: 1, name: "Ada", email: "ada@example.com" } }),
    );
    const api = createClient({
      baseURL: "https://api.test",
      fetch,
      transformResponse: (raw) => (raw as { data: unknown }).data,
    });

    const { data } = await api.get("/users/1", { schema: User });

    expect(data).toEqual({ id: 1, name: "Ada", email: "ada@example.com" });
  });

  it("works on POST bodies too", async () => {
    const fetch = mockFetch(jsonResponse({ id: 2, name: "Grace", email: "g@example.com" }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.post("/users", { name: "Grace" }, { schema: User });

    expect(data.name).toBe("Grace");
  });

  it("applies zod transforms and defaults", async () => {
    const WithDefault = z.object({
      id: z.number(),
      role: z.string().default("member"),
      name: z.string().transform((value) => value.toUpperCase()),
    });
    const fetch = mockFetch(jsonResponse({ id: 1, name: "ada" }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.get("/users/1", { schema: WithDefault });

    expect(data).toEqual({ id: 1, role: "member", name: "ADA" });
  });

  it("validates an array response", async () => {
    const fetch = mockFetch(jsonResponse([{ id: 1, name: "Ada", email: "a@example.com" }]));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.get("/users", { schema: z.array(User) });

    expect(data).toHaveLength(1);
  });
});

describe("schema validation without zod", () => {
  it("accepts any Standard Schema implementation", async () => {
    const shouted: StandardSchemaV1<unknown, string> = {
      "~standard": {
        version: 1,
        vendor: "handwritten",
        validate: (value) =>
          typeof value === "string"
            ? { value: value.toUpperCase() }
            : { issues: [{ message: "expected a string" }] },
      },
    };

    const fetch = mockFetch(new Response("hello", { headers: { "content-type": "text/plain" } }));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const { data } = await api.get("/greeting", { schema: shouted });

    expect(data).toBe("HELLO");
  });

  it("reports the issue path", async () => {
    const failing: StandardSchemaV1<unknown, never> = {
      "~standard": {
        version: 1,
        vendor: "handwritten",
        validate: () => ({ issues: [{ message: "too small", path: ["user", "age"] }] }),
      },
    };

    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ baseURL: "https://api.test", fetch });

    const error = await api.get("/x", { schema: failing }).catch((e: unknown) => e);

    expect((error as ParseError).message).toMatch(/user\.age: too small/);
  });
});

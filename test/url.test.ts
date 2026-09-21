import { describe, expect, it } from "vitest";
import {
  applyPathParams,
  buildURL,
  isAbsoluteURL,
  joinURL,
  toSearchParams,
} from "../src/core/url.js";

describe("isAbsoluteURL", () => {
  it("recognizes absolute and protocol-relative URLs", () => {
    expect(isAbsoluteURL("https://api.example.com")).toBe(true);
    expect(isAbsoluteURL("//cdn.example.com")).toBe(true);
    expect(isAbsoluteURL("/users")).toBe(false);
    expect(isAbsoluteURL("users/1")).toBe(false);
  });
});

describe("joinURL", () => {
  it("collapses slashes between base and path", () => {
    expect(joinURL("https://api.example.com/", "/users")).toBe("https://api.example.com/users");
    expect(joinURL("https://api.example.com", "users")).toBe("https://api.example.com/users");
    expect(joinURL("https://api.example.com/v1//", "/users")).toBe(
      "https://api.example.com/v1/users",
    );
  });

  it("lets an absolute path escape the base URL", () => {
    expect(joinURL("https://api.example.com", "https://other.test/ping")).toBe(
      "https://other.test/ping",
    );
    // Protocol-relative paths carry their own origin and must bypass the base.
    expect(joinURL("https://api.example.com", "//cdn.test/a.js")).toBe("//cdn.test/a.js");
  });

  it("returns the path untouched when there is no base URL", () => {
    expect(joinURL(undefined, "/users")).toBe("/users");
  });
});

describe("toSearchParams", () => {
  it("drops null and undefined values", () => {
    expect(toSearchParams({ a: 1, b: null, c: undefined }).toString()).toBe("a=1");
  });

  it("serializes dates as ISO strings", () => {
    const params = toSearchParams({ since: new Date("2024-01-01T00:00:00.000Z") });
    expect(params.get("since")).toBe("2024-01-01T00:00:00.000Z");
  });

  it("honours each array format", () => {
    const value = { tag: ["a", "b"] };
    expect(toSearchParams(value, "repeat").toString()).toBe("tag=a&tag=b");
    expect(toSearchParams(value, "comma").toString()).toBe("tag=a%2Cb");
    expect(toSearchParams(value, "brackets").toString()).toBe("tag%5B%5D=a&tag%5B%5D=b");
    expect(toSearchParams(value, "indices").toString()).toBe("tag%5B0%5D=a&tag%5B1%5D=b");
  });

  it("omits keys whose array is empty or fully nullish", () => {
    expect(toSearchParams({ tag: [] }).toString()).toBe("");
    expect(toSearchParams({ tag: [null, undefined] }).toString()).toBe("");
  });

  it("accepts strings and URLSearchParams", () => {
    expect(toSearchParams("a=1&b=2").get("b")).toBe("2");
    expect(toSearchParams(new URLSearchParams({ a: "1" })).get("a")).toBe("1");
  });
});

describe("buildURL", () => {
  it("merges client params with request params", () => {
    const url = buildURL("https://api.example.com", "/users", { key: "abc" }, { page: 2 });
    expect(url).toBe("https://api.example.com/users?key=abc&page=2");
  });

  it("lets request params replace a client param of the same name", () => {
    const url = buildURL("https://api.example.com", "/users", { page: 1 }, { page: 9 });
    expect(url).toBe("https://api.example.com/users?page=9");
  });

  it("preserves a query string already present in the path", () => {
    const url = buildURL("https://api.example.com", "/users?sort=asc", undefined, { page: 2 });
    expect(url).toBe("https://api.example.com/users?sort=asc&page=2");
  });

  it("leaves the URL alone when there are no params", () => {
    expect(buildURL("https://api.example.com", "/users", undefined, undefined)).toBe(
      "https://api.example.com/users",
    );
  });
});

describe("nested params", () => {
  it("encodes nested objects with bracket notation", () => {
    const params = toSearchParams({ filter: { status: "open", owner: "ada" } });
    expect(decodeURIComponent(params.toString())).toBe("filter[status]=open&filter[owner]=ada");
  });

  it("encodes arrays inside nested objects", () => {
    const params = toSearchParams({ filter: { tags: ["a", "b"] } }, "brackets");
    expect(decodeURIComponent(params.toString())).toBe("filter[tags][]=a&filter[tags][]=b");
  });

  it("encodes objects inside arrays using indices", () => {
    const params = toSearchParams({ sort: [{ field: "name" }, { field: "age" }] });
    expect(decodeURIComponent(params.toString())).toBe("sort[0][field]=name&sort[1][field]=age");
  });

  it("drops nullish leaves at any depth", () => {
    const params = toSearchParams({ filter: { status: null, owner: "ada" } });
    expect(decodeURIComponent(params.toString())).toBe("filter[owner]=ada");
  });

  it("serializes nested dates as ISO strings", () => {
    const params = toSearchParams({ range: { from: new Date("2024-01-01T00:00:00.000Z") } });
    expect(decodeURIComponent(params.toString())).toBe("range[from]=2024-01-01T00:00:00.000Z");
  });

  it("stops at the depth limit instead of recursing forever", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(() => toSearchParams(cyclic as never)).not.toThrow();
  });
});

describe("applyPathParams", () => {
  it("substitutes named placeholders", () => {
    expect(applyPathParams("/users/:id/posts/:postId", { id: 7, postId: "abc" })).toBe(
      "/users/7/posts/abc",
    );
  });

  it("percent-encodes values so they cannot escape their segment", () => {
    expect(applyPathParams("/files/:name", { name: "a/b?c=d" })).toBe("/files/a%2Fb%3Fc%3Dd");
  });

  it("throws a ConfigError for a missing parameter", () => {
    expect(() => applyPathParams("/users/:id", {})).toThrow(/Missing path parameter ":id"/);
  });

  it("leaves a path without placeholders untouched", () => {
    expect(applyPathParams("/users", { id: 1 })).toBe("/users");
    expect(applyPathParams("/users/1", undefined)).toBe("/users/1");
  });
});

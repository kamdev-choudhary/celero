import { describe, expect, it } from "vitest";
import { buildURL, isAbsoluteURL, joinURL, toSearchParams } from "../src/core/url.js";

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

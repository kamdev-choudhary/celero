import { describe, expect, it } from "vitest";
import { mergeHeaders, normalizeHeaders } from "../src/core/headers.js";

describe("normalizeHeaders", () => {
  it("lowercases keys from every accepted shape", () => {
    expect(normalizeHeaders({ "Content-Type": "application/json" })).toEqual({
      "content-type": "application/json",
    });
    expect(normalizeHeaders([["X-Trace", "1"]])).toEqual({ "x-trace": "1" });
    expect(normalizeHeaders(new Headers({ Accept: "text/plain" }))).toEqual({
      accept: "text/plain",
    });
  });

  it("stringifies non-string values", () => {
    expect(normalizeHeaders({ "x-retry": 3, "x-flag": true })).toEqual({
      "x-retry": "3",
      "x-flag": "true",
    });
  });

  it("keeps nullish values as deletion markers", () => {
    expect(normalizeHeaders({ authorization: null })).toEqual({ authorization: undefined });
  });
});

describe("mergeHeaders", () => {
  it("applies later layers over earlier ones", () => {
    const merged = mergeHeaders({ accept: "text/plain" }, { Accept: "application/json" });
    expect(merged).toEqual({ accept: "application/json" });
  });

  it("removes an inherited header set to null", () => {
    const merged = mergeHeaders({ authorization: "Bearer a" }, { Authorization: null });
    expect(merged).toEqual({});
  });

  it("ignores undefined layers", () => {
    expect(mergeHeaders(undefined, { a: "1" }, undefined)).toEqual({ a: "1" });
  });
});

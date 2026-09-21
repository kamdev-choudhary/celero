import { describe, expect, it } from "vitest";
import { encodeBody, methodAllowsBody } from "../src/core/body.js";

describe("encodeBody", () => {
  it("JSON-encodes plain objects and arrays", () => {
    expect(encodeBody({ a: 1 }, "POST")).toEqual({
      body: '{"a":1}',
      contentType: "application/json",
    });
    expect(encodeBody([1, 2], "POST")).toEqual({
      body: "[1,2]",
      contentType: "application/json",
    });
  });

  it("passes strings through unlabelled", () => {
    expect(encodeBody("raw", "POST")).toEqual({ body: "raw" });
  });

  it("passes native body types through unlabelled", () => {
    const form = new FormData();
    const params = new URLSearchParams();
    const buffer = new ArrayBuffer(4);
    const view = new Uint8Array(4);

    expect(encodeBody(form, "POST")).toEqual({ body: form });
    expect(encodeBody(params, "POST")).toEqual({ body: params });
    expect(encodeBody(buffer, "POST")).toEqual({ body: buffer });
    expect(encodeBody(view, "POST")).toEqual({ body: view });
  });

  it("drops nullish bodies", () => {
    expect(encodeBody(undefined, "POST")).toEqual({ body: undefined });
    expect(encodeBody(null, "POST")).toEqual({ body: undefined });
  });

  it("drops the body on bodiless methods", () => {
    expect(encodeBody({ a: 1 }, "GET")).toEqual({ body: undefined });
    expect(encodeBody({ a: 1 }, "HEAD")).toEqual({ body: undefined });
  });
});

describe("methodAllowsBody", () => {
  it("is false only for GET and HEAD", () => {
    expect(methodAllowsBody("GET")).toBe(false);
    expect(methodAllowsBody("HEAD")).toBe(false);
    expect(methodAllowsBody("POST")).toBe(true);
    expect(methodAllowsBody("DELETE")).toBe(true);
  });
});

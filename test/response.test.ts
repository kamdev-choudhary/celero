import { describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import { mockFetch } from "./helpers.js";

const api = (response: Response) => createClient({ fetch: mockFetch(response) });

describe("responseType auto", () => {
  it("parses application/json", async () => {
    const client = api(
      new Response('{"a":1}', { headers: { "content-type": "application/json" } }),
    );
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toEqual({ a: 1 });
  });

  it("parses vendor +json media types", async () => {
    const client = api(
      new Response('{"a":1}', {
        headers: { "content-type": "application/vnd.api+json; charset=utf-8" },
      }),
    );
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toEqual({ a: 1 });
  });

  it("reads text/* as text", async () => {
    const client = api(new Response("hi", { headers: { "content-type": "text/html" } }));
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toBe("hi");
  });

  it("reads xml as text", async () => {
    const client = api(new Response("<a/>", { headers: { "content-type": "application/xml" } }));
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toBe("<a/>");
  });

  it("keeps unknown media types as bytes", async () => {
    const client = api(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "application/octet-stream" },
      }),
    );
    const data = await client.get("https://x.test/").then((r) => r.data);
    expect(data).toBeInstanceOf(Blob);
    expect((data as Blob).size).toBe(3);
  });

  it("reads multipart/form-data as FormData", async () => {
    const form = new FormData();
    form.set("a", "1");
    const client = api(new Response(form));
    const data = await client.get("https://x.test/").then((r) => r.data);
    expect(data).toBeInstanceOf(FormData);
    expect((data as FormData).get("a")).toBe("1");
  });

  it("falls back to text when there is no content type", async () => {
    const client = api(new Response("plain", { headers: { "content-type": "" } }));
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toBe("plain");
  });

  it("returns undefined for an empty body", async () => {
    const client = api(new Response("", { headers: { "content-type": "application/json" } }));
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toBeUndefined();
  });

  it("returns undefined when content-length is zero", async () => {
    const client = api(new Response(null, { headers: { "content-length": "0" } }));
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toBeUndefined();
  });

  it("returns undefined for a 205", async () => {
    const client = api(new Response(null, { status: 205 }));
    await expect(client.get("https://x.test/").then((r) => r.data)).resolves.toBeUndefined();
  });

  it("returns undefined for a 304 once the status is accepted", async () => {
    // 304 is outside the default 2xx success range, so reaching it at all means
    // opting in via validateStatus.
    const client = api(new Response(null, { status: 304 }));
    const response = await client.get("https://x.test/", {
      validateStatus: (status) => status === 304 || (status >= 200 && status < 300),
    });
    expect(response.status).toBe(304);
    expect(response.data).toBeUndefined();
  });
});

describe("explicit responseType", () => {
  it("reads arrayBuffer", async () => {
    const client = api(new Response("ab"));
    const data = await client
      .get("https://x.test/", { responseType: "arrayBuffer" })
      .then((r) => r.data);
    expect(data).toBeInstanceOf(ArrayBuffer);
    expect((data as ArrayBuffer).byteLength).toBe(2);
  });

  it("reads blob", async () => {
    const client = api(new Response("ab"));
    const data = await client.get("https://x.test/", { responseType: "blob" }).then((r) => r.data);
    expect(data).toBeInstanceOf(Blob);
  });

  it("reads formData", async () => {
    const form = new FormData();
    form.set("k", "v");
    const client = api(new Response(form));
    const data = await client
      .get("https://x.test/", { responseType: "formData" })
      .then((r) => r.data);
    expect((data as FormData).get("k")).toBe("v");
  });

  it("forces json on a text content type", async () => {
    const client = api(new Response('{"a":1}', { headers: { "content-type": "text/plain" } }));
    const data = await client.get("https://x.test/", { responseType: "json" }).then((r) => r.data);
    expect(data).toEqual({ a: 1 });
  });
});

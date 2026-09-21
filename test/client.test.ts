import { describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import { bodyOf, headerOf, jsonResponse, mockFetch, textResponse } from "./helpers.js";

interface User {
  id: number;
  name: string;
}

describe("createClient", () => {
  it("resolves paths against the base URL and parses JSON", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1, name: "Ada" }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const response = await api.get<User>("/users/1");

    expect(fetch.calls[0]!.url).toBe("https://api.example.com/users/1");
    expect(fetch.calls[0]!.init.method).toBe("GET");
    expect(response.data).toEqual({ id: 1, name: "Ada" });
    expect(response.status).toBe(200);
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type")).toBe("application/json");
  });

  it("JSON-encodes plain object bodies and sets the content type", async () => {
    const fetch = mockFetch(jsonResponse({ id: 2 }, { status: 201 }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    await api.post("/users", { name: "Grace" });

    const call = fetch.calls[0]!;
    expect(call.init.method).toBe("POST");
    expect(bodyOf(call)).toBe('{"name":"Grace"}');
    expect(headerOf(call, "content-type")).toBe("application/json");
  });

  it("passes native body types through without labelling them", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ fetch });

    const form = new FormData();
    form.set("file", "contents");
    await api.post("https://api.example.com/upload", form);

    expect(fetch.calls[0]!.init.body).toBe(form);
    expect(headerOf(fetch.calls[0]!, "content-type")).toBeUndefined();
  });

  it("never sends a body on GET or HEAD", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ fetch });

    await api.request("https://api.example.com/x", { method: "GET", body: { a: 1 } });

    expect(fetch.calls[0]!.init.body).toBeUndefined();
  });

  it("merges client headers with per-request headers", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({
      baseURL: "https://api.example.com",
      headers: { authorization: "Bearer root", "x-client": "fetchflow" },
      fetch,
    });

    await api.get("/a", { headers: { Authorization: "Bearer override" } });

    expect(headerOf(fetch.calls[0]!, "authorization")).toBe("Bearer override");
    expect(headerOf(fetch.calls[0]!, "x-client")).toBe("fetchflow");
  });

  it("lets a request drop an inherited header", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({
      baseURL: "https://api.example.com",
      headers: { authorization: "Bearer root" },
      fetch,
    });

    await api.get("/public", { headers: { authorization: null } });

    expect(headerOf(fetch.calls[0]!, "authorization")).toBeUndefined();
  });

  it("returns undefined data for a 204", async () => {
    const fetch = mockFetch(new Response(null, { status: 204 }));
    const api = createClient({ fetch });

    const response = await api.delete("https://api.example.com/users/1");

    expect(response.status).toBe(204);
    expect(response.data).toBeUndefined();
  });

  it("reads text bodies as text under responseType auto", async () => {
    const fetch = mockFetch(textResponse("pong"));
    const api = createClient({ fetch });

    const response = await api.get<string>("https://api.example.com/ping");

    expect(response.data).toBe("pong");
  });

  it("honours an explicit responseType", async () => {
    const fetch = mockFetch(jsonResponse({ a: 1 }));
    const api = createClient({ fetch });

    const response = await api.get<string>("https://api.example.com/a", {
      responseType: "text",
    });

    expect(response.data).toBe('{"a":1}');
  });

  it("exposes the raw stream without consuming it", async () => {
    const fetch = mockFetch(textResponse("chunk"));
    const api = createClient({ fetch });

    const response = await api.get<ReadableStream>("https://api.example.com/s", {
      responseType: "stream",
    });

    expect(response.data).toBeInstanceOf(ReadableStream);
    expect(response.raw.bodyUsed).toBe(false);
  });

  it("applies transformResponse to the parsed body", async () => {
    const fetch = mockFetch(jsonResponse({ data: { id: 1, name: "Ada" } }));
    const api = createClient({ fetch });

    const response = await api.get<User>("https://api.example.com/u", {
      transformResponse: (data) => (data as { data: User }).data,
    });

    expect(response.data).toEqual({ id: 1, name: "Ada" });
  });

  it("applies transformRequest to the encoded body", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const api = createClient({ fetch });

    await api.post("https://api.example.com/u", { a: 1 }, {
      transformRequest: (body) => `wrapped:${String(body)}`,
    });

    expect(bodyOf(fetch.calls[0]!)).toBe('wrapped:{"a":1}');
  });

  it("attaches the resolved request to the response", async () => {
    const fetch = mockFetch(jsonResponse({ id: 1 }));
    const api = createClient({ baseURL: "https://api.example.com", fetch });

    const response = await api.get<User>("/u");

    expect(response.request.method).toBe("GET");
    expect(response.request.url).toBe("https://api.example.com/u");
    expect(response.request.attempt).toBe(1);
  });
});

describe("extend", () => {
  it("layers options over the parent client", async () => {
    const fetch = mockFetch(jsonResponse({}));
    const root = createClient({
      baseURL: "https://api.example.com",
      headers: { "x-app": "root" },
      fetch,
    });
    const child = root.extend({ headers: { "x-scope": "child" } });

    await child.get("/x");

    expect(headerOf(fetch.calls[0]!, "x-app")).toBe("root");
    expect(headerOf(fetch.calls[0]!, "x-scope")).toBe("child");
  });

  it("does not let a child mutate the parent's interceptors", async () => {
    const fetch = mockFetch(jsonResponse({}), jsonResponse({}));
    const root = createClient({ baseURL: "https://api.example.com", fetch });
    const child = root.extend();

    child.interceptors.request.use((request) => {
      request.headers["x-child-only"] = "1";
      return request;
    });

    await child.get("/a");
    await root.get("/b");

    expect(headerOf(fetch.calls[0]!, "x-child-only")).toBe("1");
    expect(headerOf(fetch.calls[1]!, "x-child-only")).toBeUndefined();
  });
});

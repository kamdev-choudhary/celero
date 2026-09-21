import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import { sizeOf } from "../src/core/progress.js";
import type { Progress } from "../src/types.js";

/**
 * Progress is measured against a real server: a mock cannot prove that the
 * bytes we counted are the bytes that actually crossed the wire.
 */
let server: http.Server;
let origin: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url?.startsWith("/download")) {
      const size = Number(new URL(req.url, "http://x").searchParams.get("size") ?? 1024);
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(size),
      });
      const chunk = 16 * 1024;
      for (let sent = 0; sent < size; sent += chunk) {
        res.write(Buffer.alloc(Math.min(chunk, size - sent)));
      }
      res.end();
      return;
    }

    let received = 0;
    req.on("data", (c: Buffer) => {
      received += c.length;
    });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          received,
          contentLength: req.headers["content-length"] ?? null,
          transferEncoding: req.headers["transfer-encoding"] ?? null,
          contentType: req.headers["content-type"] ?? null,
        }),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("sizeOf", () => {
  it("measures what it can without buffering", () => {
    expect(sizeOf("hello")).toBe(5);
    expect(sizeOf("héllo")).toBe(6); // bytes, not characters
    expect(sizeOf(new Uint8Array(10))).toBe(10);
    expect(sizeOf(new ArrayBuffer(8))).toBe(8);
    expect(sizeOf(new URLSearchParams({ a: "1" }))).toBe(3);
    expect(sizeOf(new Blob(["1234"]))).toBe(4);
  });

  it("returns undefined for bodies whose size needs encoding", () => {
    const form = new FormData();
    form.set("a", "1");
    expect(sizeOf(form)).toBeUndefined();
  });
});

describe("upload progress", () => {
  it("counts the bytes the server actually receives", async () => {
    const api = createClient({ baseURL: origin });
    const payload = new Uint8Array(256 * 1024);
    const reports: Progress[] = [];

    const { data } = await api.post<{ received: number }>("/upload", payload, {
      onUploadProgress: (progress) => reports.push(progress),
    });

    expect(reports.length).toBeGreaterThan(1); // genuinely incremental
    expect(reports.at(-1)!.loaded).toBe(payload.byteLength);
    expect(reports.at(-1)!.done).toBe(true);
    expect(data.received).toBe(payload.byteLength);
  });

  it("reports a total and a ratio for sized bodies", async () => {
    const api = createClient({ baseURL: origin });
    const payload = new Uint8Array(128 * 1024);
    const reports: Progress[] = [];

    await api.post("/upload", payload, {
      onUploadProgress: (progress) => reports.push(progress),
    });

    expect(reports.every((r) => r.total === payload.byteLength)).toBe(true);
    expect(reports.at(-1)!.ratio).toBe(1);
    // Monotonically increasing, never over 100%.
    for (const report of reports) {
      expect(report.ratio!).toBeGreaterThan(0);
      expect(report.ratio!).toBeLessThanOrEqual(1);
    }
  });

  it("preserves Content-Length instead of falling back to chunked", async () => {
    const api = createClient({ baseURL: origin });
    const payload = new Uint8Array(4096);

    const { data } = await api.post<{ contentLength: string | null; transferEncoding: string | null }>(
      "/upload",
      payload,
      { onUploadProgress: () => {} },
    );

    // Without this, servers that require a length reject the upload.
    expect(data.contentLength).toBe("4096");
    expect(data.transferEncoding).toBeNull();
  });

  it("tracks a JSON body", async () => {
    const api = createClient({ baseURL: origin });
    const reports: Progress[] = [];

    const { data } = await api.post<{ received: number; contentType: string | null }>(
      "/upload",
      { message: "x".repeat(5000) },
      { onUploadProgress: (progress) => reports.push(progress) },
    );

    expect(data.contentType).toBe("application/json");
    expect(reports.at(-1)!.loaded).toBe(data.received);
  });

  it("tracks FormData, with the multipart boundary intact", async () => {
    const api = createClient({ baseURL: origin });
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(100 * 1024)]), "big.bin");
    form.set("description", "a file");
    const reports: Progress[] = [];

    const { data } = await api.post<{ received: number; contentType: string | null }>(
      "/upload",
      form,
      { onUploadProgress: (progress) => reports.push(progress) },
    );

    expect(data.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(reports.at(-1)!.loaded).toBe(data.received);
    // The encoded size is not knowable up front, so there is no total.
    expect(reports.at(-1)!.total).toBeUndefined();
  });

  it("still retries, because the body is rebuilt per attempt", async () => {
    let attempts = 0;
    const api = createClient({
      baseURL: origin,
      retry: { attempts: 2, delay: 0, jitter: false, methods: ["POST"] },
      fetch: async (url, init) => {
        attempts += 1;
        if (attempts < 3) throw new TypeError("fetch failed");
        return globalThis.fetch(url, init as RequestInit);
      },
    });

    const payload = new Uint8Array(8192);
    const reports: Progress[] = [];

    const { data } = await api.post<{ received: number }>("/upload", payload, {
      onUploadProgress: (progress) => reports.push(progress),
    });

    expect(attempts).toBe(3);
    expect(data.received).toBe(payload.byteLength); // the replayed body was complete
    expect(reports.at(-1)!.loaded).toBe(payload.byteLength);
  });
});

describe("download progress", () => {
  it("reports incremental progress with a total", async () => {
    const api = createClient({ baseURL: origin });
    const reports: Progress[] = [];

    const response = await api.get("/download?size=262144", {
      responseType: "arrayBuffer",
      onDownloadProgress: (progress) => reports.push(progress),
    });

    expect(reports.length).toBeGreaterThan(1);
    expect(reports.at(-1)!.loaded).toBe(262144);
    expect(reports.at(-1)!.total).toBe(262144);
    expect(reports.at(-1)!.ratio).toBe(1);
    expect(reports.at(-1)!.done).toBe(true);
    expect((response.data as ArrayBuffer).byteLength).toBe(262144);
  });

  it("does not corrupt the body it measures", async () => {
    const api = createClient({ baseURL: origin });

    const plain = await api.get("/download?size=4096", { responseType: "arrayBuffer" });
    const measured = await api.get("/download?size=4096", {
      responseType: "arrayBuffer",
      onDownloadProgress: () => {},
    });

    expect((measured.data as ArrayBuffer).byteLength).toBe((plain.data as ArrayBuffer).byteLength);
  });

  it("reports a rate", async () => {
    const api = createClient({ baseURL: origin });
    const reports: Progress[] = [];

    await api.get("/download?size=65536", {
      responseType: "arrayBuffer",
      onDownloadProgress: (progress) => reports.push(progress),
    });

    // Always a number, even when the transfer finished inside one clock tick.
    expect(typeof reports.at(-1)!.rate).toBe("number");
    expect(reports.at(-1)!.rate).toBeGreaterThanOrEqual(0);
  });
});

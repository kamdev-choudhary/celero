# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-09-21

Initial release.

### Added

- `createClient(options)` with per-request overrides for every option, plus a
  ready-made `celero` client for one-off calls.
- Method helpers: `get`, `post`, `put`, `patch`, `delete`, `head`, `options`,
  and `request` for non-standard methods.
- `baseURL` resolution, with absolute and protocol-relative URLs bypassing it.
- Automatic JSON encoding and decoding. `FormData`, `URLSearchParams`, `Blob`,
  `ArrayBuffer`, typed arrays, streams and strings pass through untouched.
- Query parameters via `params`, with four array encodings (`repeat`,
  `brackets`, `indices`, `comma`). Nullish values are omitted; `Date` becomes
  ISO.
- Case-insensitive header merging across client and request layers, where a
  `null` value deletes an inherited header.
- Typed error hierarchy — `HttpError`, `TimeoutError`, `NetworkError`,
  `CanceledError`, `ParseError`, `ConfigError` — all extending `CeleroError`,
  each with a stable `code` and a `toJSON()` for structured logging. `HttpError`
  carries the parsed error body.
- Type guards: `isCeleroError`, `isHttpError`, `isTimeoutError`,
  `isNetworkError`, `isCanceledError`, `isParseError`.
- `timeout` composed with a caller-supplied `AbortSignal`, producing distinct
  `TimeoutError` and `CanceledError` outcomes.
- Retries with exponential backoff and full jitter, restricted to idempotent
  methods by default, honouring `Retry-After`, with `shouldRetry` and `onRetry`
  hooks. Off by default.
- Request and response interceptors running in registration order, with
  `use`/`eject`/`clear` and error-recovery support.
- `client.extend()` for child clients that inherit defaults and a copy of the
  current interceptors.
- `responseType` with content-type sniffing by default, plus `json`, `text`,
  `blob`, `arrayBuffer`, `formData` and `stream`.
- `transformRequest` and `transformResponse` hooks.
- Injectable `fetch`, resolved per request so test doubles installed after
  client creation still apply.
- `meta` for arbitrary per-request data carried through the pipeline.
- `fetchOptions` passthrough for runtime extensions such as Cloudflare's `cf`.

[0.1.0]: https://github.com/kamdev-bharatai/fetchly/releases/tag/v0.1.0

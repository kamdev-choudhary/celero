> **Historical document.** This is the original product specification the
> library was built from, kept for reference. It refers to the project by its
> working name *FetchFlow* and the package name `@fetchflow/core`; both were
> taken on npm, so the shipped package is **Celero** (`npm i celero`). The
> design below is otherwise what was built.
>
> For current usage see the [README](../README.md) and the
> [API reference](api.md).

# fetchflow — Basic Product Specification

## 1. Project

Project name:

fetchflow

Tagline:

Production networking, built on Fetch.

---

## 2. Main Idea

fetchflow is a modern, lightweight HTTP client built on top of native JavaScript `fetch()`.

The goal is to provide the features developers commonly have to implement themselves when using raw Fetch.

It should be:

- TypeScript-first
- Lightweight
- Runtime agnostic
- Zero runtime dependencies
- Tree-shakeable
- Easy to use
- Production focused
- Built on native Fetch
- Extensible

It should work in environments such as:

- Browser
- Node.js
- Bun
- Deno
- Cloudflare Workers
- React Native

Do NOT use Axios internally.

---

# 3. Basic Usage

The simplest usage should look like:

```ts
import { createClient } from "fetchflow";

const api = createClient({
  baseURL: "https://api.example.com",
});

const response = await api.get<User>("/users/123");

console.log(response.data);
```

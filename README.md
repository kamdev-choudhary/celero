# FetchFlow — Basic Product Specification

## 1. Project

Build an npm package called:

@fetchflow/core

Project name:

FetchFlow

Tagline:

Production networking, built on Fetch.

---

## 2. Main Idea

FetchFlow is a modern, lightweight HTTP client built on top of native JavaScript `fetch()`.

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
import { createClient } from "@fetchflow/core";

const api = createClient({
  baseURL: "https://api.example.com"
});

const response = await api.get<User>("/users/123");

console.log(response.data);
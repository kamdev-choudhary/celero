import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // React hook tests opt into jsdom with a per-file pragma.
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/types.ts", "src/index.ts"],
    },
  },
});

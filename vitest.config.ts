import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // React hook tests opt into jsdom with a per-file pragma.
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // Type-only and barrel modules emit no runtime behaviour to cover.
      exclude: [
        "src/types.ts",
        "src/index.ts",
        "src/query/types.ts",
        "src/query/index.ts",
        "src/react/index.ts",
      ],
    },
  },
});

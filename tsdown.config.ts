import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    query: "src/query/index.ts",
    react: "src/react/index.ts",
  },
  format: ["esm", "cjs"],
  platform: "neutral",
  external: ["react"],
  target: "es2022",
  dts: true,
  clean: true,
  treeshake: true,
  sourcemap: true,
  unbundle: false,
});

import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  { ignores: ["dist/**", "coverage/**"] },

  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // The hooks rules are the reason the `eslint-disable` comments in
  // `src/react` exist; without the plugin they suppressed nothing.
  {
    files: ["src/react/**/*.{ts,tsx}"],
    ...reactHooks.configs.flat["recommended-latest"],
  },

  {
    rules: {
      // A library has to narrow unknown input; the casts are deliberate and
      // the surrounding code documents why.
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      // Reported as an error so an accidentally unawaited promise cannot ship.
      "@typescript-eslint/no-floating-promises": "error",
      // Abort reasons and rejections from a shared in-flight request are
      // propagated verbatim. Wrapping a caller's `signal.reason` in an Error
      // would destroy the information the caller attached to it.
      "@typescript-eslint/prefer-promise-reject-errors": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },

  // This file is not part of the TypeScript project, so the type-aware rules
  // have no program to consult.
  {
    files: ["eslint.config.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Tests reach into internals and assert on loose shapes on purpose.
  {
    files: ["test/**/*.{ts,tsx}"],
    rules: {
      // Fixtures are `async` because `queryFn` and `mutationFn` return
      // promises by contract, not because they have anything to await.
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/unbound-method": "off",
    },
  },
);

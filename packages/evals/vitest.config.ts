import { defineConfig } from "vitest/config";

/**
 * Evals, not tests: `*.eval.ts` only, run by `pnpm evals` (never by `pnpm check`, which runs each
 * package's `test` script; this package has none). live.eval.ts skips itself without a key.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.eval.ts"],
    globalSetup: ["./src/global-setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});

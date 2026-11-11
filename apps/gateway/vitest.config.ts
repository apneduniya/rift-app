import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./src/test/global-setup.ts"],
    // vi.waitFor waits up to 15 s, not 1 s, on a loaded CI box (OT-074).
    setupFiles: ["../../scripts/test/wait-for-default.ts"],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});

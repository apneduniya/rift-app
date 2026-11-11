import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // vi.waitFor waits up to 15 s, not 1 s, on a loaded CI box (OT-074); a test gets 30 s, not
    // Vitest's 5 s, so that wait can finish.
    setupFiles: ["../../scripts/test/wait-for-default.ts"],
    testTimeout: 30_000,
  },
});

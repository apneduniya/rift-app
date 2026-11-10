import { defineConfig } from "vitest/config";

export default defineConfig({
  // vi.waitFor waits up to 15 s, not 1 s, on a loaded CI box (OT-074).
  test: { setupFiles: ["../../scripts/test/wait-for-default.ts"] },
});

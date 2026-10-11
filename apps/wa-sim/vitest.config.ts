import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose `root` points at the UI.
export default defineConfig({
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});

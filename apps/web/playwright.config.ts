import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end sign-up against a running dev stack (scripts/dev/up.sh): fake Google, fake or real
 * AI plan, fake apps, the WhatsApp simulator and the gateway. Not part of `pnpm check`.
 *   RIFT_WEB_URL (default http://localhost:3000) · RIFT_SHOTS=/tmp to save screenshots
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: process.env["RIFT_WEB_URL"] ?? "http://localhost:3000",
    ...devices["iPhone 13"],
    viewport: { width: 390, height: 844 },
    browserName: "chromium",
  },
});

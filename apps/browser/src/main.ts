import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { createRunnerServer } from "./server.js";

/**
 * The browser runner as started in its VM: by the local box provider in development (one process
 * per task, BOX_MODE-style env) or by the browser VM template on Boat. Headless Chromium with its
 * own sandbox; a fresh browser per task.
 */
const token = process.env["BOX_AGENT_TOKEN"];
if (!token || token.length < 24) throw new Error("BOX_AGENT_TOKEN is not set");
const port = Number(process.env["PORT"] ?? 4790);
// In the Boat template: a root helper (one sudoers rule) that sets the egress allowlist per read.
const helper = process.env["BROWSER_EGRESS_HELPER"];
const run = promisify(execFile);
createRunnerServer({
  token,
  ...(helper
    ? {
        egress: async (targets: string[]) => {
          await run("sudo", ["-n", helper, ...targets], { timeout: 30_000 });
        },
        // A browsing session (ADR-0033): public http(s), never private ranges.
        egressWeb: async () => {
          await run("sudo", ["-n", helper, "--web"], { timeout: 30_000 });
        },
      }
    : {}),
  browser: () => chromium.launch({ headless: true }),
  // Development (local box provider) only: a fake booking site on this machine.
  ...(process.env["NODE_ENV"] !== "production" && process.env["BROWSE_ALLOW_PRIVATE"] === "1"
    ? { browseAllowPrivate: true }
    : {}),
  log: (line) => process.stdout.write(`${line}\n`),
}).listen(port, process.env["BOX_AGENT_HOST"] ?? "0.0.0.0", () => {
  process.stdout.write(`browser runner listening on :${port}\n`);
});

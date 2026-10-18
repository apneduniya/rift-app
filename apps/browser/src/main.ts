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
createRunnerServer({
  token,
  browser: () => chromium.launch({ headless: true }),
  log: (line) => process.stdout.write(`${line}\n`),
}).listen(port, process.env["BOX_AGENT_HOST"] ?? "0.0.0.0", () => {
  process.stdout.write(`browser runner listening on :${port}\n`);
});

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ClaudeCliDriver } from "@rift/agent-driver/claude-cli";
import { CodexDriver } from "@rift/agent-driver/codex";
import { createBoxAgent, type DriverSet } from "./server.js";

/**
 * In a household box (ADR-0016 §1a): WORKSPACE_ROOT=/home/user/workspace on Boat, or
 * `.box-dev/boxes/<id>/workspace` locally. Each member's sign-in lives in
 * `<root>/accounts/<user id>/.claude` and `.codex`, never inside a turn folder.
 *
 * BOX_ACCOUNTS=single is the developer's shared box (BOX_MODE=shared): one sign-in for everyone,
 * from CLAUDE_CONFIG_DIR / CODEX_HOME (default ~/.claude, ~/.codex).
 */
const token = process.env["BOX_AGENT_TOKEN"];
if (!token || token.length < 24) throw new Error("BOX_AGENT_TOKEN (≥ 24 chars) is not set");
const workspaceRoot = resolve(process.env["WORKSPACE_ROOT"] ?? join(process.cwd(), ".box-dev"));
const port = Number(process.env["PORT"] ?? 4900);
const host = process.env["BOX_AGENT_HOST"] ?? "127.0.0.1";
const single = process.env["BOX_ACCOUNTS"] === "single";
const signInRoot = join(workspaceRoot, "accounts");

const cache = new Map<string, DriverSet>();
function driversFor(account: string): DriverSet {
  const key = single ? "single" : account;
  let set = cache.get(key);
  if (!set) {
    const dir = join(signInRoot, key);
    // Both CLIs expect their config folder to exist (Codex refuses a missing CODEX_HOME).
    if (!single)
      for (const sub of [".claude", ".codex"])
        mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
    set = {
      claude: new ClaudeCliDriver({
        configDir: single
          ? (process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"))
          : join(dir, ".claude"),
        extraDenyPaths: [signInRoot],
      }),
      codex: new CodexDriver({
        codexHome: single
          ? (process.env["CODEX_HOME"] ?? join(homedir(), ".codex"))
          : join(dir, ".codex"),
      }),
    };
    cache.set(key, set);
  }
  return set;
}

const agent = createBoxAgent({ token, workspaceRoot, signInRoot, drivers: driversFor });
agent.listen(port, host, () =>
  process.stdout.write(
    `box agent on ${host}:${port}, workspace ${workspaceRoot}${single ? " (one shared sign-in)" : ""}\n`,
  ),
);

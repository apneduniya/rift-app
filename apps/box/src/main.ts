import { homedir } from "node:os";
import { join } from "node:path";
import { ClaudeCliDriver } from "@rift/agent-driver/claude-cli";
import { CodexDriver } from "@rift/agent-driver/codex";
import { createBoxAgent } from "./server.js";

/**
 * In a real box: CLAUDE_CONFIG_DIR=/workspace/.claude, CODEX_HOME=/workspace/.codex,
 * WORKSPACE_ROOT=/workspace. Local development defaults to the developer's own sign-in.
 */
const token = process.env["BOX_AGENT_TOKEN"];
if (!token || token.length < 24) throw new Error("BOX_AGENT_TOKEN (≥ 24 chars) is not set");
const workspaceRoot = process.env["WORKSPACE_ROOT"] ?? join(process.cwd(), ".box-dev");
const port = Number(process.env["PORT"] ?? 4900);

const agent = createBoxAgent({
  token,
  workspaceRoot,
  drivers: {
    claude: new ClaudeCliDriver({
      configDir: process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"),
    }),
    codex: new CodexDriver({ codexHome: process.env["CODEX_HOME"] ?? join(homedir(), ".codex") }),
  },
});
agent.listen(port, "127.0.0.1", () =>
  process.stdout.write(`box agent on 127.0.0.1:${port}, workspace ${workspaceRoot}\n`),
);

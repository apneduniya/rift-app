import { mkdirSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join, resolve } from "node:path";
import { ClaudeCliDriver } from "@rift/agent-driver/claude-cli";
import { CodexDriver } from "@rift/agent-driver/codex";
import { MemoryWatch } from "./metrics.js";
import { startInboxSweep } from "./retention.js";
import { createBoxAgent, type DriverSet } from "./server.js";
import { Transcriber } from "./transcriber.js";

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

/** A member left the family: stop their CLIs and forget them (the agent deletes the folders). */
async function forgetAccount(account: string): Promise<void> {
  const set = cache.get(account);
  cache.delete(account);
  await Promise.all(Object.values(set ?? {}).map((d) => d?.close().catch(() => undefined)));
}

// Voice notes (ADR-0014): whisper.cpp and ffmpeg from the box image; locally from
// scripts/dev/whisper.sh. Without a model, transcription answers `unavailable`.
const transcriber = new Transcriber({
  whisperBin: process.env["WHISPER_BIN"] ?? "whisper-cli",
  ffmpegBin: process.env["FFMPEG_BIN"] ?? "ffmpeg",
  model: process.env["WHISPER_MODEL"] || undefined,
  fallbackModel: process.env["WHISPER_FALLBACK_MODEL"] || undefined,
  // One thread per vCPU by default: boxes start at different sizes (small has 2, standard 4).
  threads: Number(process.env["WHISPER_THREADS"] ?? availableParallelism()),
});
const agent = createBoxAgent({
  token,
  workspaceRoot,
  signInRoot,
  drivers: driversFor,
  // The developer's shared box has one sign-in (their own): never removable.
  ...(single ? {} : { forgetAccount }),
  transcriber,
  // Peak memory and OOM kills for the box manager's sizing (GET /metrics).
  memory: new MemoryWatch().start(),
});
// Inbox retention (ADR-0014 §5): attachments go 30 days after they arrived; on start and daily.
startInboxSweep(workspaceRoot);
agent.listen(port, host, () =>
  process.stdout.write(
    `box agent on ${host}:${port}, workspace ${workspaceRoot}${single ? " (one shared sign-in)" : ""}\n`,
  ),
);

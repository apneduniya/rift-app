import { mkdirSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join, resolve } from "node:path";
import { ClaudeCliDriver } from "@rift/agent-driver/claude-cli";
import { CodexDriver } from "@rift/agent-driver/codex";
import { ARG_ROOT, isolationMode, isolationOff, isolationUsers } from "./isolation.js";
import { MemoryWatch } from "./metrics.js";
import { startInboxSweep } from "./retention.js";
import { createBoxAgent, DEFAULT_ACCOUNT, type DriverSet } from "./server.js";
import { Transcriber } from "./transcriber.js";

/**
 * In a household box (ADR-0016 §1a): WORKSPACE_ROOT=/home/user/workspace on Boat, or
 * `.box-dev/boxes/<id>/workspace` locally. Each member's sign-in lives in
 * `<root>/accounts/<user id>/.claude` and `.codex`, never inside a turn folder.
 *
 * BOX_ISOLATION=users (the Boat template and the Docker image, ADR-0026): every member and chat
 * group is a Unix user and each turn's CLI runs as its folder's user, through the root helper
 * (isolation.ts). The helper picks the config folders and hands a shared plan's access token over,
 * so the drivers' config folders below matter only with isolation off. Unset or `off`: everything
 * runs as this process's user, as on a developer's Mac; logged at start, refused in production.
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
const mode = isolationMode();
if (mode === "users" && single) throw new Error("BOX_ACCOUNTS=single needs BOX_ISOLATION=off");
const isolation =
  mode === "users" ? isolationUsers({ root: workspaceRoot }) : isolationOff(workspaceRoot);

const cache = new Map<string, DriverSet>();
function driversFor(account: string): DriverSet {
  const key = single ? "single" : account;
  let set = cache.get(key);
  if (!set) {
    // With isolation, `default` only answers /health (`--version`, as this process's user); its
    // config folders are the agent's own, never a member's.
    const dir =
      mode === "users" && account === DEFAULT_ACCOUNT
        ? join(homedir(), "health")
        : join(signInRoot, key);
    // Both CLIs expect their config folder to exist (Codex refuses a missing CODEX_HOME). With
    // isolation the helper creates a member's, owned by their user (`isolation.account`).
    if (!single && (mode === "off" || account === DEFAULT_ACCOUNT))
      for (const sub of [".claude", ".codex"])
        mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
    const runtime = account === DEFAULT_ACCOUNT ? undefined : isolation.runtime(account);
    set = {
      claude: new ClaudeCliDriver({
        configDir: single
          ? (process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"))
          : join(dir, ".claude"),
        // Claude's file tools never read the sign-ins or another process's /proc entries.
        extraDenyPaths: [signInRoot, "/proc"],
        ...(mode === "users" ? { tempDir: ARG_ROOT, groupReadableArgFiles: true } : {}),
        runtime,
      }),
      codex: new CodexDriver({
        codexHome: single
          ? (process.env["CODEX_HOME"] ?? join(homedir(), ".codex"))
          : join(dir, ".codex"),
        runtime,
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
  // With isolation (ADR-0026) the member's folders belong to their own Unix user: the helper stops
  // their processes and deletes their folders, user and every copy of their plan's token.
  await isolation.removeMember(account);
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

// Fail closed: with isolation on, the agent does not serve until the helper has set up the
// workspace (and migrated folders from a box built before it).
await isolation.prepare();
process.stdout.write(
  `${JSON.stringify({ event: "isolation", mode: mode === "users" ? "users" : "off (dev)" })}\n`,
);

const agent = createBoxAgent({
  token,
  workspaceRoot,
  signInRoot,
  drivers: driversFor,
  // The developer's shared box has one sign-in (their own): never removable.
  ...(single ? {} : { forgetAccount }),
  transcriber,
  isolation,
  // The browsing reviewer's model on a ChatGPT plan (ADR-0036); unset: reviews there ask.
  reviewModelCodex: process.env["BOX_REVIEW_MODEL_CODEX"] || undefined,
  // Peak memory and OOM kills for the box manager's sizing (GET /metrics).
  memory: new MemoryWatch().start(),
});
// Inbox retention (ADR-0014 §5): attachments go 30 days after they arrived; on start and daily.
startInboxSweep(workspaceRoot);
agent.listen(port, host, () =>
  process.stdout.write(
    `box agent on ${host}:${port}, workspace ${workspaceRoot}, isolation ${mode === "users" ? "users" : "off (dev)"}${single ? " (one shared sign-in)" : ""}\n`,
  ),
);

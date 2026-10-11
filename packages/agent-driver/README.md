# @rift/agent-driver

> Status: Draft · 2026-10-12 · Owner: Harshith

The box agent (ADR-0016 §2) uses this package to drive the **unmodified** Claude Code and Codex CLIs,
signed in with the user's own plan. It does not use the Claude Agent SDK.

- `@rift/agent-driver`: the `AgentDriver` interface, turn and event types, environment allowlist, process helpers and the turn scheduler.
- `@rift/agent-driver/claude-cli`: `ClaudeCliDriver` drives `claude` over stream-json and the control protocol.
- `@rift/agent-driver/codex`: `CodexDriver` drives `codex app-server` over JSON-RPC.

## Provenance

This is a trimmed fork of BugleRock's rocky-proxy (`core`, `claude-cli` and `codex` only), licensed Apache-2.0. Reuse was approved in ADR-0016 §2a. Rocky-proxy's `claude` and `sdk` packages were not taken, because both use the Agent SDK.

Each file derived from rocky-proxy has a header that names the original file and says what was modified for Rift. For credits, see `NOTICE` and `LICENSE`. For the research behind the fork, see `docs/research/cli-driver-research.md`.

## API

```ts
import type { AgentDriver, TurnRequest, DriverEvent } from "@rift/agent-driver";
import { ClaudeCliDriver } from "@rift/agent-driver/claude-cli";
import { CodexDriver } from "@rift/agent-driver/codex";

const driver: AgentDriver = new ClaudeCliDriver({ configDir: "/workspace/.claude" });
// or: new CodexDriver({ codexHome: "/workspace/.codex" })

for await (const event of driver.turn({
  turnId,
  prompt,
  mode: "queue",
  cwd: "/workspace/members/<user_id>", // ADR-0016 §1a
  resumeId, // CLI session / thread id from Postgres
  mcp: { url: toolhostUrl, turnToken }, // the only MCP server
  allowedTools: ["Read(./**)", "Glob(./**)", "Grep(./**)", "mcp__rift__send_to_user"],
  maxTurns: 12,
  wallClockMs: 120_000,
})) {
  // Every event has turnId; the last one is exactly one `result` or `error`.
}
```

| Method                       | Box endpoint       | Notes                                                                                                                 |
| ---------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `health()`                   | `GET /health`      | Runs `--version` and compares the result with `PINNED_CLI_VERSIONS`                                                   |
| `authStart()`                | `POST /auth/start` | Claude: `claude auth login --claudeai` over pipes, returns `{ url }`. Codex: device code, returns `{ url, userCode }` |
| `authCode(code)`             | `POST /auth/code`  | Claude only: writes the pasted code to the login process's stdin                                                      |
| `authStatus()`               | `GET /auth/status` | `{ signedIn, planType? }`, never an email or token. An API key does not count as signed in                            |
| `rateLimits()`               |                    | Plan windows (Claude `get_usage`, Codex `account/rateLimits/read`)                                                    |
| `turn(req)`                  | `POST /turn`       | One CLI process per turn. `queue` waits for the running turn; `steer` interrupts it and runs next                     |
| `cancel(turnId)` / `close()` | `POST /cancel`     | Sends the CLI's own interrupt first; kills the process group only as a fallback                                       |

### Terminal events

Every turn ends with exactly one terminal event:

- `result` with `success`, `error` or `interrupted`. A turn that Rift cancelled or steered is reported as `interrupted`.
- `error` with one of these codes: `auth_required`, `spawn_failed`, `process_exited`, `protocol_error`, `turn_timeout`, `crash_loop`, `duplicate_turn`, `invalid_request` or `closed`.

When `fatal` is true, the CLI process died. The next turn starts a fresh process.

An `auth_required` event is always followed by an `error` event with code `auth_required`. Errors that Codex will retry arrive as `warning` events with kind `retry`, so they never end the turn.

### Fixes to rocky-proxy (ADR-0016 §2a, research §4)

| #   | Fix                                                                                                                                                                                                                                                                                    | Where                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 1   | Headless Claude sign-in: piped `claude auth login`, the URL parsed from its output, the code written to stdin. `setup-token` is never used and credential files are never read                                                                                                         | `claude-cli/auth.ts`                                         |
| 2   | The environment is built from an allowlist. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY` (plus OAuth-token and base-URL variables) are always stripped. `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are set. CLI memory is off                                                      | `core/env.ts`, `claude-cli/options.ts`, `codex/options.ts`   |
| 3   | Codex supervision: an exit ends the stream with a fatal error. Teardown sends SIGTERM to the process group, then SIGKILL. A crash-loop guard stops repeated restarts                                                                                                                   | `codex/jsonrpc.ts`, `core/process.ts`, `core/crash-guard.ts` |
| 4   | `turnId` is on every event and each turn has exactly one terminal event. A cancel waits until the Codex turn id is known. Cancel goes through interrupt, with a kill as fallback                                                                                                       | `core/turns.ts`, both drivers                                |
| 5   | Locked flags: max turns, setting sources, a settings file, Bash/WebFetch/WebSearch disallowed, an explicit allowlist, a rift-only MCP config. The token goes in a 0600 file for Claude and an env var for Codex, never on argv. Codex config is sent per thread and as a `-c` fallback | `claude-cli/options.ts`, `codex/options.ts`                  |
| 6   | `auth_required` event                                                                                                                                                                                                                                                                  | both `normalize.ts`                                          |
| 7   | stderr kept in a bounded ring buffer. `rate_limit_event` and `account/rateLimits/updated` are reported as `rate_limits` events                                                                                                                                                         | `core/ring-buffer.ts`, both normalisers                      |
| 8   | Pinned CLI versions (`core/versions.ts`) and NDJSON replay fixtures (`*/fixtures/*.ndjson`)                                                                                                                                                                                            |                                                              |

The Claude settings file also has deny rules that stop the file tools from reaching the CLI config directory (the user's sign-in), the per-turn arg-file directory (the turn token) and any `extraDenyPaths`, such as other members' and group folders (ADR-0016 §1a). Deny rules override `allowedTools`.

Tests use fake processes (`src/testing/`). No test starts a real `claude` or `codex`.

## Open spike items (M0)

- **Claude sign-in over pipes.** Check that `claude auth login --claudeai` prints the URL and reads the code without a TTY, and check the exact output format that `parseClaudeLoginUrl` assumes. If a TTY is needed, switch to node-pty.
- **Claude status.** Find the `authMethod` value for a claude.ai sign-in. `parseClaudeAuthStatus` treats anything API-key-like as signed out.
- **`--setting-sources`.** The default is `project`. The research suggested `""`; confirm whether `""` also stops `CLAUDE.md` from loading. Also confirm that `--print` together with stream-json input behaves like rocky-proxy's verified mode, which ran without `--print`. Evaluate `--permission-prompts none` and `--restricted` as alternatives.
- **Deny-rule path syntax.** Confirm that `Read(//abs/path/**)` is the absolute-path form on the pinned CLI and that these rules block reads of `CLAUDE_CONFIG_DIR` and the arg-file directory. See `denyRulesForPaths`.
- **`rate_limit_event` utilization.** Confirm the unit (fraction or percent). The mapping lives in `mapRateLimitInfo`.
- **Codex per-thread `config`.** Check that dotted keys work in `thread/start` and `thread/resume`, and which of the per-thread map and the `-c` flags to keep (`configTransport`). Verify these keys on the pinned version: `features.memories`, `features.shell_tool`, `web_search`, `mcp_servers.rift.bearer_token_env_var` and `enabled_tools`. Note that `-c` cannot remove MCP servers already defined in `CODEX_HOME/config.toml`, so Rift must keep that file free of them.
- **Codex `account/updated`.** Confirm that `authMode: null` really means signed out.
- **Fixtures.** Re-record the synthetic fixtures from the pinned binaries and add live-binary replay tests in the box image.
- **Latency.** Measure first-token latency with one process per turn.

## Deviations from the research sketch

- `TurnRequest` gains `cwd`, because each member or group folder gets its own session (ADR-0016 §1a overrides the sketch's fixed `/workspace`). It also gains an optional `model`.
- `health()` returns the version check, `{ ok, cliVersion, pinnedVersion, versionMatches }`. `close()` was added for box shutdown.
- `steer` interrupts the running turn and runs the new one next, for both CLIs. Native Codex `turn/steer` is a possible follow-up.
- The Codex wire types are a curated subset checked against `generate-ts` output from 0.162.1. The 585 generated files were not vendored. `cross-spawn` was dropped because boxes run Linux.
- Rocky's attachments, fork/rollback/compact, model listing, runtime MCP changes and profile handling were all dropped.
- Codex sign-in and status go through app-server (`account/login/start` with `chatgptDeviceCode`, and `account/read`) rather than the `codex login --device-auth` and `codex login status` commands named in ADR-0016 §2. Codex turns also run on app-server, not on `codex exec`, following the decision in §2a to keep rocky-proxy's app-server driver.
- Requests are validated by hand (`core/policy.ts`). Zod is not yet a dependency; the box agent's HTTP layer should validate with zod (conventions §2).
- Claude runs with `--print`, which rocky-proxy did not pass, and with `--setting-sources project`. ADR-0016 needs follow-up edits for these flags and for `cwd` in `TurnRequest`.
- The Codex driver has no `--max-turns` equivalent. `maxTurns` applies only to Claude; `wallClockMs` bounds both CLIs.

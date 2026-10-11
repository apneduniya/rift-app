# CLI driver research: how the box agent drives Claude Code and Codex

> Status: Research · 2026-10-11

**Question.** The box agent (ADR-0016 §2) must drive an **unmodified** Claude Code or Codex CLI. The user signs in with their **own** subscription. Each turn must be headless and streamed, with resume, cancel, steer, injected MCP config, a tool allowlist and no Bash. Should Rift reuse BugleRock's `rocky-proxy`, fork it, or adopt an open-source alternative such as T3 Code?

**Short answer: (b), fork and trim rocky-proxy.** Take `core`, `claude-cli` and `codex` into a Rift package, `packages/agent-driver`. Drop the `claude` package (Agent SDK) and the `sdk` facade. Fix the eight gaps in §2.4, borrowing named patterns from T3 Code, ACP and sandbox-agent. No alternative fits better (§3).

---

## 1. Comparison table

| Option | Claude path | Codex path | Licence | Fit for the box |
|---|---|---|---|---|
| rocky-proxy `claude-cli` + `codex` + `core` | Drives the `claude` binary directly (stream-json and the control protocol) | `codex app-server` JSON-RPC over stdio | Apache-2.0 (`package.json` fields) | Good base. Needs the eight fixes in §2.4 |
| rocky-proxy `claude` | Wraps `@anthropic-ai/claude-agent-sdk` | — | Apache-2.0 | **Excluded**: conflicts with subscription auth (platform-constraints §5) |
| rocky-proxy `sdk` facade | Registers `ClaudeProvider` (Agent SDK) by default | — | Apache-2.0 | **Excluded**: imports the Agent SDK |
| T3 Code, ACP adapters, sandbox-agent, coder/agentapi, vibe-kanban, happy-cli, `@openai/codex-sdk` | **Pending.** Verification still running (§3) | Pending | Pending | Pending |

---

## 2. rocky-proxy analysis

Location: `/Users/thatsmeadarsh/myprograms/rocky/packages/rocky-proxy` (BugleRock repo `buglerock-capital/irock-desktop`). The packages were added in June 2026; last change 2026-09-22. There are about 10.5k lines of TypeScript, including the generated Codex protocol types.

### 2.1 Licence

- All five `package.json` files declare `"license": "Apache-2.0"`: `core`, `claude`, `claude-cli`, `codex` and `sdk`.
- **No package has its own LICENSE file.**
- The repo root `LICENSE.md` is Apache-2.0, with a copyright line naming the upstream project the desktop app was forked from.
- Apache-2.0 is permissive, so copying is allowed. Copied files must keep the licence header, and Rift should add a NOTICE entry.

### 2.2 Architecture

- **`core`** holds the provider-agnostic contracts:
  - `AgentProvider`, `AgentSession`, `AuthController` and `ProviderCapabilities` (`core/src/provider.ts`, `core/src/auth.ts`).
  - The unified `RockyEvent` union (`core/src/events.ts`): `session_init`, `text_delta`, `thinking_delta`, `tool_call*`, `tool_result`, `plan`/`todo`, `usage`, `context`, `subagent`, `mcp_status`, `warning`, `result` (success/error/interrupted), `error` (with fatal/retryable) and `raw`.
  - Permissions as a callback, `PermissionHandler` → allow/deny (`core/src/permissions.ts`); the default denies everything.
  - `crossSpawn` for spawning processes (`core/src/process-spawn.ts`).
  - `withClaudeProfile` (`core/src/profile.ts`).
- **`claude-cli`** runs one long-lived `claude` process per session (`claude-cli/src/transport.ts`):
  - Flags: `--output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`, plus model, permission mode, effort, `--resume`/`--fork-session`, `--allowedTools`/`--disallowedTools`, system prompt via `-file` flags, and `--mcp-config <file> --strict-mcp-config` (`claude-cli/src/options.ts`).
  - Control protocol: `initialize`, `interrupt`, `set_model`, `set_permission_mode`, `mcp_set_servers`, `mcp_status`, `get_usage`. It answers `can_use_tool` and honours `control_cancel_request`.
  - Teardown kills the process group with SIGTERM, then SIGKILL. Temp argument files are created mode 0600 and removed on every exit path.
- **`codex`** speaks the `codex app-server` JSON-RPC protocol (`codex/src/jsonrpc.ts`, `codex/src/session.ts`):
  - Uses `thread/start|resume|fork`, `turn/start`, a real mid-turn `turn/steer` (with fallback to send), `turn/interrupt`, `account/read` and `model/list`.
  - The protocol types are vendored from `codex app-server generate-ts`, pinned to codex-cli 0.142.5.
  - The approval switch is exhaustive over every server request (`codex/src/approvals.ts`).
  - Auth uses `account/login/start` with `chatgptDeviceCode`, which returns a URL and a user code; `account/login/completed` settles the wait, and `account/rateLimits/read` gives limits (`codex/src/auth.ts`).
- **`claude`** wraps `@anthropic-ai/claude-agent-sdk` `query()` (`claude/src/session.ts`). **Do not use it.** The Agent SDK path needs API-key auth for third-party products (platform-constraints §5).
- **`sdk`** is the `RockyProxy` facade (`sdk/src/rocky-proxy.ts`). Its default constructor registers `ClaudeProvider`, so depending on it pulls in the Agent SDK.

### 2.3 Strengths

- Both drivers spawn the unmodified binary.
- Usage reporting covers both providers:
  - Claude subscription windows (5-hour and weekly) come from `get_usage` (`claude-cli/src/usage.ts`).
  - Codex rate limits come from `account/rateLimits/*`.
- Codex device-code sign-in suits a headless box: the box returns the URL and code, and the user approves on OpenAI's page.
- `--strict-mcp-config` with an explicit config file means only Rift's toolhost is reachable.
- Process hygiene on the Claude path is careful: process groups, escalating kills, and temp files cleaned up even after a spawn failure.
- Tests pass: 48 in `core`, 63 in `claude-cli` and 98 in `codex` (run 2026-10-11). **All of them are mocked.** No test runs a live binary.

### 2.4 Gaps and bugs against Rift's box contract

1. **Claude sign-in cannot run headless.** `claude-cli/src/auth.ts` spawns `claude auth login --claudeai` with `stdio: 'ignore'` and then polls `auth status`. It never captures the sign-in URL and never accepts the pasted code, so it cannot back `/auth/start` and `/auth/code`.
   - Spike item: does the CLI print the URL and read the code over plain pipes, or does it need a TTY (node-pty)?
   - `claude setup-token` and Codex's `chatgptAuthTokens` login type are **off-limits**, because both hand tokens to the host.
2. **The environment can change who pays.**
   - `ClaudeCliAuthController` seeds an API key from `process.env.ANTHROPIC_API_KEY` and injects it into sessions. A stray key would silently override the user's subscription.
   - `withClaudeProfile` reads a desktop `claude-profiles` file.
   - Codex spawns with the full `process.env`.
   - Fix: a minimal env allowlist, with `CLAUDE_CONFIG_DIR` and `CODEX_HOME` set explicitly and provider keys always stripped.
3. **A Codex crash hangs the turn.** `CodexRpcClient.onExit` rejects pending requests but never signals the session, so `CodexSession.output` is never closed. Also, `close()` is a bare `proc.kill()`, with no process-group escalation.
4. **No turn identity.**
   - Events carry no `turnId`.
   - Claude `send()` is fire-and-forget.
   - Codex `interrupt()` does nothing until the first notification sets `currentTurnId`, so an early cancel is lost.
   - The box contract needs `turn(turnId)` to return a stream that always ends in a terminal event, and `cancel(turnId)` to work.
5. **Missing ADR-0016 §5 settings.**
   - Claude has no `--max-turns`.
   - Claude has no `--setting-sources`, so user or project settings and hooks can load.
   - There is no enforced deny list (`Bash`, `WebFetch`, `WebSearch`).
   - Codex maps no tool allowlist and treats MCP as configured only through `config.toml`. Its `ThreadStartParams` has a `config` override map (`codex/src/protocol/generated/v2/ThreadStartParams.ts`). Passing `mcp_servers.rift` and sandbox or shell limits per thread through that map is **unverified**; test it in the spike.
6. **No `auth_required` event on either path** (ADR-0016 §3 depends on one). A 401 or expired sign-in surfaces only as a generic error.
7. **Unbounded stderr buffers** in both transports (`this.stderr +=`).
8. **Version drift.** The protocol is pinned to codex-cli 0.142.5 and the control protocol to claude 2.1.x. The box image must pin the same CLI versions and regenerate the types on every bump.

Also note: `status()` returns the account email. The box should return only signed-in yes/no and plan type.

---

## 3. Alternatives

**Pending.** A separate verification pass is still collecting licence, activity and capability data for each project, with sources: T3 Code, the Zed ACP adapters, rivet-dev sandbox-agent, coder/agentapi, vibe-kanban, happy-cli, `@openai/codex-sdk` and the Codex app-server. Nothing here is filled in from memory.

The criteria that decide each candidate:
- Does its Claude path use the Agent SDK? If so, it is disqualified.
- Does its Codex path drive the unmodified binary? Embedding codex-core fails the "unmodified" requirement.
- Is the licence file permissive?
- Does it run as a Node library inside the box?
- Does sign-in work without the host collecting tokens?

---

## 4. Recommendation (provisional until §3 is complete)

**(b) Fork and trim rocky-proxy** into `packages/agent-driver`, Apache-2.0 headers kept:

```
packages/agent-driver/
  core/        events (+turnId, auth_required), Driver/Turn types, env allowlist, spawn
  claude-cli/  stream-json + control protocol; headless auth (URL capture + code to stdin)
  codex/       app-server JSON-RPC; device-code auth; per-thread config overrides
```

Per-turn model:
- Spawn the CLI per turn with `--resume` / `thread/resume`. This keeps the no-replay rule simple and lets each turn rotate its 10-minute turn token in the MCP config.
- Always use the same cwd, `/workspace`, because Claude transcripts are stored per cwd.
- Store the CLI session or thread id in Postgres.

```ts
type ProviderId = 'claude' | 'codex';
interface TurnRequest {
  turnId: string; prompt: string; mode: 'queue' | 'steer';
  resumeId?: string;                       // CLI session / thread id from Postgres
  mcp: { url: string; turnToken: string }; // toolhost only
  allowedTools: string[]; maxTurns: number;
}
type DriverEvent = RockyEvent & { turnId: string }
  | { type: 'auth_required'; turnId: string; provider: ProviderId };
interface AgentDriver {
  health(): Promise<{ ok: true; cliVersion: string }>;
  authStart(): Promise<{ url: string; userCode?: string }>;  // never tokens
  authCode(code: string): Promise<void>;                     // Claude only
  authStatus(): Promise<{ signedIn: boolean; planType?: string }>;
  rateLimits(): Promise<RateLimits | undefined>;
  turn(req: TurnRequest): AsyncIterable<DriverEvent>;        // always ends in result|error
  cancel(turnId: string): Promise<void>;
}
```

Caveats:
- Hosted Codex on a ChatGPT plan still depends on OpenAI's Sign in with ChatGPT waitlist (platform-constraints §5).
- Claude hosting relies on the unmodified-binary carve-out (Q1).
- Adopting this driver needs an ADR-0016 amendment.

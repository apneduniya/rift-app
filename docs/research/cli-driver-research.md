# CLI driver research: how the box agent drives Claude Code and Codex

> Status: Research · 2026-10-11

**Question.** The box agent (ADR-0016 §2) must drive an **unmodified** Claude Code or Codex CLI. The user signs in with their **own** subscription. Each turn must be headless and streamed, with resume, cancel, steer, injected MCP config, a tool allowlist and no Bash. Should Rift reuse BugleRock's `rocky-proxy`, fork it, or adopt an open-source alternative such as T3 Code?

**Short answer: (b), fork and trim rocky-proxy.** Take `core`, `claude-cli` and `codex` into a Rift package, `packages/agent-driver`. Drop the `claude` package (Agent SDK) and the `sdk` facade. Fix the eight gaps in §2.4 with patterns borrowed from T3 Code, codex-acp and `@openai/codex-sdk`. Every multi-provider alternative runs Claude through the Agent SDK, which rules it out (§3).

---

## 1. Comparison table

Verified 2026-10-11 via `gh api` and shallow clones under `/tmp/cli-driver-research/`. "Agent SDK" means the project uses `@anthropic-ai/claude-agent-sdk`, which platform-constraints §5 rules out for subscription auth.

| Option | Licence (file checked) | Language | Last commit / release | Claude path | Codex path | Fit for Rift's box |
|---|---|---|---|---|---|---|
| **rocky-proxy** `core` + `claude-cli` + `codex` | Apache-2.0 (root `LICENSE.md`; `package.json` fields; no per-package file) | TypeScript | 2026-09-22 (internal) | **Binary direct**: stream-json + control protocol | `codex app-server` JSON-RPC | **Best base.** Needs the eight fixes in §2.4 |
| rocky-proxy `claude`, `sdk` | Apache-2.0 | TypeScript | 2026-09-22 | Agent SDK | — | **Excluded** (Agent SDK) |
| T3 Code (`pingdotgg/t3code`) | MIT (T3 Tools Inc.) | TypeScript (Effect) | 2026-10-11 / v0.0.45, 2026-10-02 | Agent SDK `query()` with `pathToClaudeCodeExecutable` | Own Effect client for app-server (`packages/effect-codex-app-server`) | Excluded as a dependency: Agent SDK, and the code is woven into a desktop app. Borrow patterns |
| `claude-agent-acp` (was zed `claude-code-acp`) | Apache-2.0 | TypeScript | 2026-10-10 / v0.89.1 | Agent SDK 0.3.293 | — | **Excluded** (Agent SDK) |
| `codex-acp` (`agentclientprotocol/codex-acp`, TS rewrite) | Apache-2.0 (JetBrains copyright; GitHub shows NOASSERTION) | TypeScript | 2026-10-10 / v2.2.2 | — | app-server JSON-RPC; bundles `@openai/codex` | Codex-only and speaks ACP, an editor protocol. Borrow its recovery code |
| `zed-industries/codex-acp` (Rust) | Apache-2.0 | Rust | 2026-07-22, **archived** | — | Embedded Rust codex crates | Excluded (archived; not the unmodified binary) |
| rivet-dev sandbox-agent (`rivet-dev/agents`) | Apache-2.0 | Rust daemon + TS SDK | 2026-10-08 / v0.5.2 | Via `claude-agent-acp`, so Agent SDK | Via `codex-acp` | Excluded (Agent SDK, Rust daemon). Good reference for a box HTTP API |
| `coder/agentapi` | MIT | Go | 2026-09-13, **archived/deprecated** | Drives the TUI through a terminal emulator | Same | Excluded (deprecated; screen-scraping) |
| happy (`slopus/happy`; `happy-cli` repo archived 2026-02) | MIT | TypeScript | 2026-10-11 / cli-1.2.5 | Agent SDK 0.3.295 | `codex mcp-server` bridge; app-server migration planned (`docs/plans/codex-app-server-migration.md`) | Excluded (Agent SDK) |
| `@openai/codex-sdk` (`openai/codex` `sdk/typescript`) | Apache-2.0 | TypeScript | 2026-10-11 / rust-v0.162.1 | — | Spawns the binary: `codex exec --experimental-json` with `--config` overrides and `resume <id>` | Usable, but too thin for Rift: no steer, no approvals, no login, no rate limits |

Capability matrix for the candidates that remain:

| Capability | rocky `claude-cli` | rocky `codex` | `@openai/codex-sdk` | codex-acp |
|---|---|---|---|---|
| Subscription sign-in through the provider's own flow | Partial: browser + localhost only; **needs headless URL/code** | Yes: ChatGPT device code | No (uses existing `CODEX_HOME` sign-in) | Yes (`login.ts`) |
| Session resume | Yes (`--resume`) | Yes (`thread/resume`) | Yes (`exec resume`) | Yes |
| Streaming events | Yes (partial messages) | Yes | Yes (JSONL events) | Yes (ACP updates) |
| Cancel / interrupt | Yes (`interrupt` control) | Yes (`turn/interrupt`) | Kill via `AbortSignal` | Yes |
| Steer / queue | Interrupt + resend | Real `turn/steer` | No | Yes (`SteeringQueue.ts`) |
| MCP config injection | Yes (`--mcp-config` + `--strict-mcp-config`) | **No** (relies on config.toml; the per-thread `config` map is unverified) | Yes (`--config mcp_servers.*`) | Yes |
| Tool allowlist | Yes (`--allowedTools` / `--disallowedTools`) | No | Via `--config` only | Partial |
| Permission callbacks | Yes (`can_use_tool`) | Yes (exhaustive) | No | Yes |
| Usage / rate limits | Yes (`get_usage`) | Yes (`account/rateLimits/*`) | Token usage only | Yes (`RateLimitsMap.ts`) |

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

**Finding: every maintained multi-provider driver runs Claude through the Agent SDK.** That covers T3 Code, the ACP adapter, sandbox-agent (via ACP) and happy's remote mode.

The Agent SDK itself also spawns the `claude` binary. The difference is contractual: the SDK docs say third parties may not offer claude.ai login or rate limits through it ([Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)).

Only two other projects drive the binary directly:
- **vibe-kanban** (Apache-2.0, Rust, sunsetting) implements the control protocol itself (`crates/executors/src/executors/claude.rs`, `claude/protocol.rs`).
- **Crystal** (MIT, deprecated) runs it through node-pty.

That leaves rocky-proxy's `claude-cli` as the only maintained TypeScript option. That makes it the right base for a subscription-signed, unmodified-binary box. On Codex, everyone serious has converged on `codex app-server` JSON-RPC.

- **T3 Code**: MIT, very active.
  - Claude: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` imports `query` from the Agent SDK and points `pathToClaudeCodeExecutable` at the local binary.
  - Claude sign-in: there is no in-app flow. `apps/server/src/provider/ClaudeProvider.ts` tells the user to "Run `claude auth login`".
  - Codex: `packages/effect-codex-app-server` (typed client with schemas and replay fixtures) and `CodexAdapterV2.ts`.
  - Patterns worth borrowing:
    - A typed `CodexAppServerProcessExitedError` that ends the turn as `terminated` instead of hanging (`CodexAdapterV2.ts`).
    - stderr drained in the background rather than buffered (`effect-codex-app-server/src/client.ts`).
    - `rate_limit_event` read from the Claude stream mid-turn and merged into the same windows as `get_usage` (`provider/claudeUsageLimits.ts`).
    - An NDJSON event logger for replay tests (`provider/EventNdjsonLogger.ts`).
  - Too entangled with Effect and the desktop app to extract as a library.
- **ACP adapters.**
  - `claude-agent-acp` (Apache-2.0) wraps the Agent SDK, so it is excluded. Its auth code is still useful evidence (`src/acp-agent.ts` around line 2646): in remote environments (`NO_BROWSER`, `SSH_*`, `CLAUDE_CODE_REMOTE`), `claude auth login` "would fall back to a device-code-like manual flow". That suggests Rift's `/auth/start` + `/auth/code` design can work. The spike must still confirm it works over pipes and does not need a TTY.
  - `codex-acp` was rewritten in TypeScript under `agentclientprotocol` (Apache-2.0); the Rust original is archived. It drives app-server and has a production-grade recovery layer worth copying: `src/app-server-recovery/` (`CodexAppServerSupervisor.ts`, `CrashLoopGuard.ts`, `ConnectionLoss.ts`), plus `SteeringQueue.ts` and `RateLimitsMap.ts`.
  - ACP itself is an editor-to-agent protocol. It adds a layer Rift does not need between the box agent and the CLI.
- **rivet-dev sandbox-agent**: Apache-2.0. A Rust daemon inside the sandbox exposes a universal HTTP API and launches agents through ACP adapters (`sandbox-agent/server/packages/agent-management/src/agents.rs`), so its Claude path is the Agent SDK. It is the closest product analogue to Rift's box agent; use it as an API design reference, not as a dependency.
- **coder/agentapi**: MIT, deprecated and archived. It emulates a terminal around the TUI. Not suitable.
- **happy** (`slopus/happy`, `packages/happy-cli`): MIT.
  - Remote mode uses the Agent SDK. Local mode runs `claude` with inherited stdio.
  - Codex runs through app-server (`src/codex/codexAppServerClient.ts`).
  - Not suitable.
- **vibe-kanban**: Apache-2.0, Rust, sunsetting.
  - Claude: `claude -p --output-format=stream-json --input-format=stream-json --include-partial-messages --replay-user-messages --permission-prompt-tool=stdio`.
  - Codex: app-server.
  - Its Rust control-protocol types are a useful cross-check for the wire subtypes Anthropic does not document (`can_use_tool`, `initialize`, `interrupt`, `set_permission_mode`).
- **Anti-patterns, do not copy:**
  - T3 Code runs its own ChatGPT PKCE OAuth and writes the tokens into a managed `CODEX_HOME` (`provider/CodexChatGptAuth.ts`).
  - sandbox-agent extracts `~/.claude/.credentials.json` and `~/.codex/auth.json` (`server/packages/agent-credentials`).
  - Both mean the host handles user credentials, which ADR-0016 forbids. Use only the CLI's own `codex login --device-auth` / `account/login/start {chatgptDeviceCode}` and `claude auth login`.
- **`@openai/codex-sdk`**: Apache-2.0, official.
  - It spawns the unmodified `codex` binary (`sdk/typescript/src/exec.ts`: `exec --experimental-json`, repeated `--config key=value`, `resume <threadId>`).
  - It uses whatever sign-in sits in `CODEX_HOME` (ChatGPT or API key) and only sets `CODEX_API_KEY` if one is passed.
  - It copies the full `process.env` unless `env` is overridden.
  - It has no steer, no approvals and no login, so the rocky `codex` app-server driver is richer.
  - Its `--config` flattening is the pattern to copy for per-turn MCP injection (`--config mcp_servers.rift.url=…`) if per-thread `config` on app-server proves unreliable.

---

## 4. Recommendation

**(b) Fork and trim rocky-proxy** into `packages/agent-driver`. Keep the Apache-2.0 headers and add a NOTICE entry. Do not take `claude` (Agent SDK) or `sdk` (it imports `claude`). No alternative fits better: each one either runs Claude through the Agent SDK, is archived, or is Codex-only.

```
packages/agent-driver/
  core/        DriverEvent (+turnId, auth_required, rate_limits), AgentDriver/TurnRequest types,
               env allowlist, spawn + process-group kill, bounded stderr ring buffer
  claude-cli/  stream-json + control protocol; headless auth (capture URL, write code to stdin)
  codex/       app-server JSON-RPC; device-code auth; per-thread config overrides; supervisor
  testing/     NDJSON replay fixtures recorded from the pinned CLI versions
```

Concrete changes, each fixing a gap in §2.4:

| # | Change | Borrowed from |
|---|---|---|
| 1 | Headless Claude sign-in: spawn `claude auth login --claudeai` with piped stdio (node-pty if the spike shows a TTY is needed); parse the URL; `/auth/code` writes the code to stdin; never use `setup-token` | `claude-agent-acp` remote-login detection |
| 2 | Build the env from an explicit allowlist; set `CLAUDE_CONFIG_DIR=/workspace/.claude` and `CODEX_HOME=/workspace/.codex`; always strip `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `CODEX_API_KEY`; delete `withClaudeProfile` | `@openai/codex-sdk` `env` override |
| 3 | Codex process supervision: `onExit` closes the event stream with a fatal `error`; process-group SIGTERM, then SIGKILL; crash-loop guard | T3 Code `CodexAppServerProcessExitedError`; codex-acp `app-server-recovery/` |
| 4 | Turn identity: every event carries `turnId`; `turn()` always ends in `result` or `error`; queue a cancel until the Codex turn id is known | codex-acp `SteeringQueue.ts` |
| 5 | Lock down the Claude flags: `--max-turns`, `--setting-sources ""` (verify), `--disallowedTools Bash,WebFetch,WebSearch`, explicit `--allowedTools`. Codex: per-thread `config` for `mcp_servers.rift` with a read-only sandbox, falling back to `--config` at spawn | `@openai/codex-sdk` `--config` flattening |
| 6 | Map sign-in failures to `auth_required` (Claude 401 / `authentication_failed` results; Codex `account/updated` with no account) | — |
| 7 | Bounded stderr buffer; stream `rate_limit_event` into rate-limit updates | T3 Code `claudeUsageLimits.ts` |
| 8 | Pin the CLI versions in the box image; regenerate Codex types on each bump; add live-binary replay tests | T3 Code `EventNdjsonLogger.ts` |

Run model:
- **One CLI process per turn**, resuming the stored session (`--resume <id>` / `thread/resume`). This keeps the no-replay rule simple and lets each turn carry a fresh 10-minute turn token in the MCP config.
- The cwd is always `/workspace`, because Claude transcripts are stored per cwd.
- The CLI session or thread id lives in Postgres.

Interface mapped to the box contract (ADR-0016 §2):

```ts
type ProviderId = 'claude' | 'codex';
interface TurnRequest {
  turnId: string; prompt: string; mode: 'queue' | 'steer';
  resumeId?: string;                       // CLI session / thread id from Postgres
  mcp: { url: string; turnToken: string }; // toolhost only, strict
  allowedTools: string[]; maxTurns: number; wallClockMs: number;
}
type DriverEvent =
  | (RockyEvent & { turnId: string })
  | { type: 'auth_required'; turnId: string; provider: ProviderId }
  | { type: 'rate_limits'; turnId: string; limits: RateLimits };
interface AgentDriver {
  readonly provider: ProviderId;
  health(): Promise<{ ok: true; cliVersion: string }>;           // GET  /health
  authStart(): Promise<{ url: string; userCode?: string }>;      // POST /auth/start (never tokens)
  authCode(code: string): Promise<void>;                         // POST /auth/code (Claude only)
  authStatus(): Promise<{ signedIn: boolean; planType?: string }>; // GET /auth/status (no email)
  rateLimits(): Promise<RateLimits | undefined>;
  turn(req: TurnRequest): AsyncIterable<DriverEvent>;            // POST /turn; ends in result|error
  cancel(turnId: string): Promise<void>;                         // POST /cancel
}
```

CLI facts that affect the driver (verified against [cli-reference](https://code.claude.com/docs/en/cli-reference), [authentication](https://code.claude.com/docs/en/authentication) and [headless](https://code.claude.com/docs/en/headless)):
- **Cancel through the `interrupt` control request.** SIGTERM exits with code 143 and leaves the turn unfinished. Kill the process only after the interrupt has timed out.
- **`--permission-prompt-tool stdio` is undocumented.** The docs describe that flag as naming an MCP tool. Pin the CLI version, and evaluate the documented `--permission-prompts host|none` (v2.1.259+).
- **`--max-turns` leaves queued stream-json messages queued.** This is another reason to run one process per turn.
- **`claude auth status` prints JSON by default** and exits 0 when signed in, 1 when not. `authMethod` tells claude.ai sign-in apart from an API key, which supports the env-strip check.

Caveats:
- Hosted Codex on a ChatGPT plan still depends on OpenAI's Sign in with ChatGPT waitlist (platform-constraints §5).
- Claude hosting relies on the unmodified-binary carve-out, which needs founders' sign-off (Q1).
- Adopting this driver needs an ADR-0016 amendment.
- Spike items:
  - Does Claude headless login work over pipes?
  - Does `--setting-sources` behave as expected?
  - Are Codex per-thread `config` overrides for MCP and sandbox reliable?
  - Measure first-token latency with a process per turn.

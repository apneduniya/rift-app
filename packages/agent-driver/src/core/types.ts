import type { DriverEvent, ProviderId } from "./events.js";
import type { RateLimits } from "./usage.js";

/** One headless CLI turn (box contract `POST /turn`, ADR-0016 §2 and §4). */
export interface TurnRequest {
  /** Rift's turn id. Stamped on every event; used by `cancel`. */
  turnId: string;
  /** The assembled turn prompt (untrusted content already fenced by the caller). */
  prompt: string;
  /** `queue` waits for the running turn; `steer` interrupts it and runs next. */
  mode: "queue" | "steer";
  /**
   * Absolute working directory: the member's or group's folder (ADR-0016 §1a). Claude stores
   * transcripts per cwd, so a session only resumes from the cwd it was created in.
   */
  cwd: string;
  /** CLI session id (Claude) or thread id (Codex) from Postgres. Omit to start fresh. */
  resumeId?: string | undefined;
  /** The toolhost MCP endpoint and this turn's short-lived token. The only MCP server allowed. */
  mcp: { url: string; turnToken: string };
  /**
   * Tools pre-approved for this turn, in Claude's naming (`Read`, `Glob`, `mcp__rift__send_to_user`).
   * Anything else that asks for permission is denied. Bash / WebFetch / WebSearch are rejected.
   */
  allowedTools: string[];
  /** Upper bound on agentic turns (Claude `--max-turns`). */
  maxTurns: number;
  /** Wall-clock budget; on expiry the turn is interrupted and ends with `turn_timeout`. */
  wallClockMs: number;
  /** Model override where the user's plan allows it; default is the plan's own default. */
  model?: string | undefined;
  /**
   * More absolute directories this turn's file tools must not touch: in a household box, the
   * other members' and groups' folders and every sign-in folder (ADR-0016 §1a). Added to the
   * driver's own deny list.
   */
  denyPaths?: readonly string[] | undefined;
  /**
   * Absolute paths of photos sent with this turn's messages, inside `cwd` (ADR-0014 as built).
   * Codex gets them as image input; Claude opens them itself with its Read tool, so ignores this.
   */
  images?: readonly string[] | undefined;
}

/**
 * One short model call with no tools (ADR-0036 amendment: the browsing reviewer on the person's
 * own plan). Runs in its own process beside any turn, never through the turn queue: a review is
 * asked for while the agent's turn is waiting on it. Fresh session, nothing saved, one turn.
 */
export interface OneShotRequest {
  /**
   * An empty folder the CLI can't write, made for this call by the caller and removed after;
   * never a turn folder, where the agent could plant a CLAUDE.md or AGENTS.md.
   */
  cwd: string;
  /** Claude: an alias such as `haiku`. Codex: a model name. */
  model: string;
  /** The caller's fixed instructions (system prompt) and the one user message. */
  system: string;
  prompt: string;
  /** On expiry the process is killed and the result is `timeout`. */
  timeoutMs: number;
  /** As for a turn. */
  denyPaths?: readonly string[] | undefined;
  /**
   * Called once the CLI process is gone (after the result, its stop and any kill), or at once if
   * it never started. `oneShot` returns before that: the box keeps the folder's user to this call
   * until then, since the process may still hold a shared plan's token (ADR-0026).
   */
  onExited?: (() => void) | undefined;
}

export type OneShotErrorCode =
  "timeout" | "auth_required" | "usage_limit" | "spawn_failed" | "failed";

/** The final text, or why there is none. Never carries the prompt, the answer of a failed run, or stderr. */
export type OneShotResult = { ok: true; text: string } | { ok: false; code: OneShotErrorCode };

export type HealthStatus =
  | { ok: true; cliVersion: string; pinnedVersion: string; versionMatches: boolean }
  | { ok: false; pinnedVersion: string; error: string };

/** What the user needs to sign in on the provider's own page. Never a token. */
export interface AuthStartResult {
  url: string;
  /** Codex device code the user types on OpenAI's page. Claude has none. */
  userCode?: string | undefined;
}

/** Signed in or not, and the plan type. Never an email or a token. */
export interface AuthStatusResult {
  signedIn: boolean;
  planType?: string | undefined;
}

/** The box agent's view of one provider CLI (box contract, ADR-0016 §2). */
export interface AgentDriver {
  readonly provider: ProviderId;
  /** `GET /health`: is the pinned CLI runnable. No side effects. */
  health(): Promise<HealthStatus>;
  /** `POST /auth/start`: run the CLI's own sign-in and return the provider URL. */
  authStart(): Promise<AuthStartResult>;
  /** `POST /auth/code`: Claude only, pass the pasted code to the CLI's stdin. */
  authCode(code: string): Promise<void>;
  /** `GET /auth/status`. */
  authStatus(): Promise<AuthStatusResult>;
  /**
   * Ask the CLI to refresh its stored sign-in now, as the sign-in's owner. The box calls it before
   * handing a shared plan's access token to another member's turn (ADR-0026). Best effort.
   */
  refreshSignIn?(): Promise<void>;
  /** Current plan limits, if the provider reports them. */
  rateLimits(): Promise<RateLimits | undefined>;
  /** `POST /review`: one tool-less model call beside any running turn. Never throws. */
  oneShot?(request: OneShotRequest): Promise<OneShotResult>;
  /** `POST /turn`: always ends in exactly one `result` or `error` event. */
  turn(request: TurnRequest): AsyncIterable<DriverEvent>;
  /** `POST /cancel`: stop a queued or running turn. Unknown ids are ignored. */
  cancel(turnId: string): Promise<void>;
  /** Stop everything (box shutdown). Pending turns end with `closed`. */
  close(): Promise<void>;
}

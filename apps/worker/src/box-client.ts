import { type BoxEndpoint, boxHeaders, boxUrl } from "@rift/box-manager";

/**
 * Talks to a household box's agent (ADR-0016 §2). The box manager resolves which box and whose
 * sign-in (`account`) a turn uses; this only runs the turn and keeps its outcome.
 */
export interface BoxTurnRequest {
  provider: "claude" | "codex";
  /** The sign-in (plan owner's user id) inside the household box. */
  account: string;
  turnId: string;
  prompt: string;
  mode: "queue" | "steer";
  cwd: string;
  resumeId?: string;
  mcp: { url: string; turnToken: string };
  allowedTools: string[];
  maxTurns: number;
  wallClockMs: number;
  model?: string;
  /** Codex only: absolute paths of photos inside `cwd`, passed as image input. */
  images?: string[];
  /** Codex only: absolute paths of documents inside `cwd`; the box adds their text, fenced. */
  documents?: string[];
}

/** What the worker keeps from a turn's event stream: never the content, only the outcome. */
export interface BoxTurnOutcome {
  status: "success" | "error" | "interrupted";
  errorCode?: string;
  sessionId?: string;
  model?: string;
  toolCalls: string[];
  /** Names of the tool calls whose result was an error (refused or failed); never the output. */
  failedTools?: string[];
  /** Milliseconds from request to: CLI session ready, first tool call, end of turn. */
  timings: { sessionMs?: number; firstToolMs?: number; totalMs?: number };
  /** Which CLI session key the turn used and the session it continued (null: fresh). */
  session?: { scope: string; resumedFrom: string | null; tainted?: boolean };
  /** The sign-in (plan owner) the turn ran on. */
  account?: string;
  /**
   * What the CLI said about the plan's usage limits during the turn: the time it is limited
   * until (ISO), or null when it said the plan is usable. Absent when it said nothing.
   */
  limitedUntil?: string | null;
  /**
   * The model ended without answering someone who was waiting, so it was asked once more, in the
   * same session, to answer (`turn.ts`, the reply nudge). How that second run ended.
   */
  nudge?: {
    status: BoxTurnOutcome["status"];
    errorCode?: string;
    totalMs?: number;
    /** Why the nudge run ended as `box_stream` (OT-126). */
    stream?: BoxStreamBreak;
  };
  /** Why a turn ended as `box_stream` (OT-126). Shapes and counts only, never content. */
  stream?: BoxStreamBreak;
}

/**
 * What broke a box's event stream (OT-126): the connection closed (`closed`), or a line wasn't
 * JSON (`bad_line`, e.g. a proxy or error page answering 200). With how many events had arrived,
 * the response's content type, and the shape of the first byte, so an HTML page and an NDJSON
 * stream that dropped look different in the turn's outcome.
 */
export interface BoxStreamBreak {
  kind: "closed" | "bad_line";
  events: number;
  contentType: string | null;
  firstByte: "json" | "html" | "other" | "none";
}

/** The kind of the first non-space character the box sent, never the character itself. */
function firstByteOf(text: string | null): BoxStreamBreak["firstByte"] {
  const c = text?.trimStart()[0];
  if (c === undefined) return "none";
  if (c === "{" || c === "[") return "json";
  if (c === "<") return "html";
  return "other";
}

/** A plan limit window as the box streams it (`rate_limits` events, agent-driver `RateLimits`). */
interface WireWindow {
  usedPercent?: number;
  resetsAt?: number;
}
interface WireLimits {
  primary?: WireWindow;
  secondary?: WireWindow;
  weeklySonnet?: WireWindow;
  status?: string;
}

/**
 * One turn can report several windows (Claude: one per event). Once any says the plan is at its
 * limit, it stays limited for the turn, until the latest reset; null only if none did.
 */
export function mergeLimit(sofar: string | null | undefined, next: string | null): string | null {
  if (!next) return sofar ?? null;
  if (!sofar) return next;
  return next > sofar ? next : sofar;
}

/** If no reset time is known, a limited plan is tried again after this long. */
const LIMIT_RETRY_MS = 60 * 60_000;

/**
 * From a `rate_limits` event: until when the plan is at its limit (Claude says `rejected`; a
 * Codex window at 100%), or null when it isn't. The latest reset of a full window, else an hour.
 */
export function limitedUntilOf(limits: WireLimits, now = Date.now()): string | null {
  const windows = [limits.primary, limits.secondary].filter((w): w is WireWindow => Boolean(w));
  const full = windows.filter((w) => (w.usedPercent ?? 0) >= 100);
  if (limits.status !== "rejected" && full.length === 0) return null;
  const resets = (full.length > 0 ? full : windows)
    .map((w) => w.resetsAt)
    .filter((t): t is number => typeof t === "number" && t * 1000 > now)
    .map((t) => t * 1000);
  return new Date(resets.length > 0 ? Math.max(...resets) : now + LIMIT_RETRY_MS).toISOString();
}

interface WireEvent {
  type: string;
  limits?: WireLimits;
  model?: string;
  subtype?: string;
  code?: string;
  sessionId?: string;
  name?: string;
  id?: string;
  isError?: boolean;
}

export async function runBoxTurn(
  box: BoxEndpoint,
  request: BoxTurnRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<BoxTurnOutcome> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetchImpl(boxUrl(box, "/turn"), {
      method: "POST",
      headers: { ...boxHeaders(box), "content-type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch {
    return { status: "error", errorCode: "box_unreachable", toolCalls: [], timings: {} };
  }
  // A box agent from before documents (one still running since a deploy, or whose update failed:
  // ADR-0037 §5-6) refuses the key with a 400 before the turn starts. Send the same turn once more
  // without it: Codex then answers from the prompt's path lines, as it did before (review bot on
  // #117).
  if (res.status === 400 && request.documents?.length) {
    const { documents: _documents, ...older } = request;
    return runBoxTurn(box, older, fetchImpl);
  }
  if (!res.ok || !res.body)
    return { status: "error", errorCode: `http_${res.status}`, toolCalls: [], timings: {} };

  const outcome: BoxTurnOutcome = {
    status: "error",
    errorCode: "no_result",
    toolCalls: [],
    timings: {},
  };
  const names = new Map<string, string>();
  const decoder = new TextDecoder();
  let buffer = "";
  let first: string | null = null;
  let events = 0;
  let kind: BoxStreamBreak["kind"] = "closed";
  // A box stopped mid-turn ("other side closed") or a line that isn't JSON ends the turn with
  // `box_stream`, never an exception: callers have already claimed the turn and must close it
  // (OT-053). What was seen so far (session, tool calls) is kept; a turn whose final event had
  // already arrived keeps that result.
  const take = (raw: string) => {
    const line = raw.trim();
    if (!line) return;
    let event: WireEvent;
    try {
      event = JSON.parse(line) as WireEvent;
    } catch (error) {
      kind = "bad_line";
      throw error;
    }
    apply(outcome, event, Date.now() - started, names);
    events++;
  };
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      if (first === null && buffer.trim()) first = buffer;
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        take(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
      }
    }
    // A last line with no newline (a one-line error page answering 200, or a final event the box
    // didn't terminate) is still a line: parse it rather than drop it as `no_result`.
    buffer += decoder.decode();
    if (first === null && buffer.trim()) first = buffer;
    take(buffer);
  } catch {
    if (outcome.timings.totalMs === undefined) {
      outcome.status = "error";
      outcome.errorCode = "box_stream";
      outcome.timings.totalMs = Date.now() - started;
      outcome.stream = {
        kind,
        events,
        // The media type only (no parameters), short: it lands in the turn's stored outcome.
        contentType: res.headers.get("content-type")?.split(";")[0]?.trim().slice(0, 60) ?? null,
        firstByte: firstByteOf(first),
      };
    }
  }
  return outcome;
}

function apply(
  outcome: BoxTurnOutcome,
  e: WireEvent,
  elapsedMs: number,
  names: Map<string, string>,
): void {
  if (e.type === "session_init" && e.sessionId) {
    outcome.sessionId = e.sessionId;
    if (e.model) outcome.model = e.model;
    outcome.timings.sessionMs ??= elapsedMs;
  } else if (e.type === "tool_call" && e.name) {
    outcome.toolCalls.push(e.name);
    if (e.id) names.set(e.id, e.name);
    outcome.timings.firstToolMs ??= elapsedMs;
  } else if (e.type === "tool_result" && e.isError && e.id) {
    // A tool the toolhost refused or the CLI rejected: kept by name, so a silent turn says why.
    (outcome.failedTools ??= []).push(names.get(e.id) ?? "unknown");
  } else if (e.type === "result") {
    outcome.timings.totalMs = elapsedMs;
    outcome.status =
      e.subtype === "success" ? "success" : e.subtype === "interrupted" ? "interrupted" : "error";
    delete outcome.errorCode;
  } else if (e.type === "rate_limits" && e.limits) {
    outcome.limitedUntil = mergeLimit(outcome.limitedUntil, limitedUntilOf(e.limits));
  } else if (e.type === "error") {
    outcome.timings.totalMs = elapsedMs;
    outcome.status = "error";
    outcome.errorCode = e.code ?? "error";
  }
}

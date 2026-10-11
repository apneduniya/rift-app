/*
 * Derived from rocky-proxy `core/src/events.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: trimmed to the events a box turn needs, added `auth_required` and
 * `rate_limits`, and every event on the driver stream carries `turnId` (see DriverEvent).
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import type { ContextWindow } from "./context.js";
import type { RateLimits, Usage } from "./usage.js";

/** Which CLI a driver runs. */
export type ProviderId = "claude" | "codex";

/** Emitted once the CLI session (Claude) or thread (Codex) is known. Store `sessionId` to resume. */
export interface SessionInitEvent {
  type: "session_init";
  sessionId: string;
  model?: string | undefined;
  cwd?: string | undefined;
  tools?: string[] | undefined;
  mcpServers?: { name: string; status: string }[] | undefined;
}

/** Incremental assistant output text. */
export interface TextDeltaEvent {
  type: "text_delta";
  text: string;
}

/** Incremental reasoning text. */
export interface ThinkingDeltaEvent {
  type: "thinking_delta";
  text: string;
}

/** A tool call started streaming its input (live only; the full `tool_call` follows). */
export interface ToolCallStartEvent {
  type: "tool_call_start";
  id: string;
  name: string;
}

/** A fragment of a tool call's raw input JSON (live only). */
export interface ToolInputDeltaEvent {
  type: "tool_input_delta";
  id: string;
  delta: string;
}

/** The agent invoked a tool. */
export interface ToolCallEvent {
  type: "tool_call";
  id: string;
  name: string;
  input: unknown;
}

/** A fragment of a running tool's output (live only). */
export interface ToolOutputDeltaEvent {
  type: "tool_output_delta";
  id: string;
  delta: string;
}

/** The result of a previously emitted tool call. */
export interface ToolResultEvent {
  type: "tool_result";
  id: string;
  output: unknown;
  isError: boolean;
  durationMs?: number | undefined;
}

/** Token / cost usage update. */
export interface UsageEvent {
  type: "usage";
  usage: Usage;
}

/** Context-window occupancy update. */
export interface ContextWindowEvent {
  type: "context";
  context: ContextWindow;
}

/** Non-blocking warning; never terminal. Retryable provider errors arrive as warnings. */
export interface WarningEvent {
  type: "warning";
  message: string;
  kind: "guardian" | "deprecation" | "config" | "retry" | "general";
  code?: string | undefined;
}

/**
 * The user's provider sign-in is missing or expired. Rift pauses this user's box turns and sends a
 * reconnect link (ADR-0016 §3). Always followed by a terminal `error` with code `auth_required`.
 */
export interface AuthRequiredEvent {
  type: "auth_required";
  provider: ProviderId;
}

/** Subscription rate-limit windows changed (Claude `rate_limit_event`, Codex `account/rateLimits/updated`). */
export interface RateLimitsEvent {
  type: "rate_limits";
  limits: RateLimits;
}

/**
 * TERMINAL. The CLI finished the turn. `interrupted` means Rift cancelled or steered it, whatever
 * the CLI itself reported.
 */
export interface ResultEvent {
  type: "result";
  subtype: "success" | "error" | "interrupted";
  isError: boolean;
  text?: string | undefined;
  usage?: Usage | undefined;
  durationMs?: number | undefined;
  numTurns?: number | undefined;
}

/**
 * TERMINAL. The turn could not run to a CLI result: spawn failure, CLI crash, sign-in needed,
 * wall-clock timeout, crash loop.
 */
export interface ErrorEvent {
  type: "error";
  message: string;
  code: DriverErrorCode;
  /** The CLI process died (or never started); the next turn starts a fresh process. */
  fatal: boolean;
}

export type DriverErrorCode =
  | "auth_required"
  | "spawn_failed"
  | "process_exited"
  | "protocol_error"
  | "turn_timeout"
  | "crash_loop"
  | "duplicate_turn"
  | "invalid_request"
  | "closed";

/** Escape hatch: a native message we do not map, carried verbatim. */
export interface RawEvent {
  type: "raw";
  provider: ProviderId;
  data: unknown;
}

/** Everything a provider normaliser can produce, before the turn id is stamped on. */
export type AgentEvent =
  | SessionInitEvent
  | TextDeltaEvent
  | ThinkingDeltaEvent
  | ToolCallStartEvent
  | ToolInputDeltaEvent
  | ToolCallEvent
  | ToolOutputDeltaEvent
  | ToolResultEvent
  | UsageEvent
  | ContextWindowEvent
  | WarningEvent
  | AuthRequiredEvent
  | RateLimitsEvent
  | ResultEvent
  | ErrorEvent
  | RawEvent;

export type TerminalEvent = ResultEvent | ErrorEvent;

/** Events with the Rift turn id stamped on. This is what `AgentDriver.turn()` yields. */
export type DriverEvent = {
  [K in AgentEvent["type"]]: Extract<AgentEvent, { type: K }> & { turnId: string };
}[AgentEvent["type"]];

export function isTerminalEvent(event: AgentEvent): event is TerminalEvent {
  return event.type === "result" || event.type === "error";
}

/** Live-only events that should not be persisted (the authoritative event always follows). */
export function isTransientEvent(event: AgentEvent): boolean {
  return (
    event.type === "tool_call_start" ||
    event.type === "tool_input_delta" ||
    event.type === "tool_output_delta"
  );
}

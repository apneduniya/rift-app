/*
 * Derived from rocky-proxy `codex/src/normalize.ts` and `codex/src/auth.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: trimmed to the box's event set; returns the turn result and the Codex turn id
 * separately so the driver decides the single terminal event and can queue an early cancel;
 * sign-in loss (`unauthorized`, HTTP 401, `account/updated` with no auth) maps to `auth_required`;
 * retryable errors become warnings; rate-limit updates become `rate_limits` events.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { buildContextWindow } from "../core/context.js";
import type { AgentEvent, ResultEvent } from "../core/events.js";
import type { RateLimits, RateLimitWindow } from "../core/usage.js";
import type {
  AccountUpdatedNotification,
  CodexErrorInfo,
  ErrorNotification,
  ItemNotification,
  RateLimitSnapshot,
  RateLimitWindowSnapshot,
  ThreadItem,
  ThreadTokenUsageUpdatedNotification,
  Turn,
  TurnError,
} from "./protocol.js";

export interface CodexDecoded {
  events: AgentEvent[];
  result?: ResultEvent | undefined;
  /** The Codex turn id, when this notification revealed it. */
  codexTurnId?: string | undefined;
  authFailed?: boolean | undefined;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** `"unauthorized"` or `{ variant: { httpStatusCode } }` → code string and HTTP status. */
export function codexErrorCode(info: CodexErrorInfo | null | undefined): {
  code?: string;
  status?: number;
} {
  if (info == null) return {};
  if (typeof info === "string") return { code: info };
  const [variant] = Object.keys(info);
  if (variant === undefined) return {};
  const status = record(record(info)[variant]).httpStatusCode;
  return typeof status === "number" ? { code: variant, status } : { code: variant };
}

export function isCodexAuthError(error: TurnError | null | undefined): boolean {
  if (!error) return false;
  const { code, status } = codexErrorCode(error.codexErrorInfo);
  return code === "unauthorized" || status === 401;
}

/**
 * Codex's "you've hit your usage limit" (`codexErrorInfo: "usageLimitExceeded"`). It is reported
 * like a `rate_limits` update with the plan rejected, so the worker stores the plan as limited
 * and the person's next turn falls back to their other plan (ADR-0005). Codex gives the reset
 * only in words, so none is passed: the worker then tries the plan again after an hour, or as soon
 * as a `account/rateLimits/updated` says it's usable.
 */
export function isCodexUsageLimit(error: TurnError | null | undefined): boolean {
  if (!error) return false;
  const { code } = codexErrorCode(error.codexErrorInfo);
  return code?.replace(/[_-]/g, "").toLowerCase() === "usagelimitexceeded";
}

const USAGE_LIMIT: AgentEvent = { type: "rate_limits", limits: { status: "rejected" } };

export function windowLabel(minutes: number | null, fallback: string): string {
  if (minutes == null) return fallback;
  if (minutes % 10_080 === 0) return minutes === 10_080 ? "weekly" : `${minutes / 10_080}w`;
  if (minutes % 1_440 === 0) return `${minutes / 1_440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function mapWindow(
  w: RateLimitWindowSnapshot | null | undefined,
  fallback: string,
): RateLimitWindow | undefined {
  if (!w) return undefined;
  return {
    usedPercent: w.usedPercent,
    windowMinutes: w.windowDurationMins ?? undefined,
    resetsAt: w.resetsAt ?? undefined,
    label: windowLabel(w.windowDurationMins, fallback),
  };
}

export function mapRateLimits(snap: RateLimitSnapshot): RateLimits {
  return {
    primary: mapWindow(snap.primary, "primary"),
    secondary: mapWindow(snap.secondary, "weekly"),
    credits: snap.credits
      ? {
          hasCredits: snap.credits.hasCredits,
          unlimited: snap.credits.unlimited,
          balance: snap.credits.balance ?? undefined,
        }
      : undefined,
    planType: snap.planType ?? undefined,
  };
}

function toolName(item: ThreadItem): string | undefined {
  const r = record(item);
  switch (item.type) {
    case "commandExecution":
      return "shell";
    case "fileChange":
      return "apply_patch";
    case "mcpToolCall":
      return `mcp__${String(r.server)}__${String(r.tool)}`;
    case "dynamicToolCall":
      return r.namespace ? `${String(r.namespace)}__${String(r.tool)}` : String(r.tool);
    case "webSearch":
      return "web_search";
    default:
      return undefined;
  }
}

function itemStarted(item: ThreadItem): AgentEvent[] {
  const name = toolName(item);
  if (!name) return [];
  const r = record(item);
  const input =
    item.type === "commandExecution"
      ? { command: r.command, cwd: r.cwd }
      : item.type === "fileChange"
        ? { changes: r.changes }
        : item.type === "webSearch"
          ? { query: r.query }
          : r.arguments;
  return [{ type: "tool_call", id: item.id, name, input }];
}

function durationOf(r: Record<string, unknown>): number | undefined {
  return typeof r.durationMs === "number" ? r.durationMs : undefined;
}

function itemCompleted(item: ThreadItem): AgentEvent[] {
  const r = record(item);
  switch (item.type) {
    case "commandExecution":
      return [
        {
          type: "tool_result",
          id: item.id,
          output: r.aggregatedOutput ?? "",
          isError: typeof r.exitCode === "number" && r.exitCode !== 0,
          durationMs: durationOf(r),
        },
      ];
    case "fileChange":
      return [
        {
          type: "tool_result",
          id: item.id,
          output: { status: r.status },
          isError: r.status === "failed",
        },
      ];
    case "mcpToolCall":
      return [
        {
          type: "tool_result",
          id: item.id,
          output: r.result ?? r.error,
          isError: r.error != null || r.status === "failed",
          durationMs: durationOf(r),
        },
      ];
    case "dynamicToolCall":
      return [
        {
          type: "tool_result",
          id: item.id,
          output: r.contentItems,
          isError: r.success === false,
          durationMs: durationOf(r),
        },
      ];
    case "webSearch":
      return [{ type: "tool_result", id: item.id, output: { query: r.query }, isError: false }];
    default:
      return [];
  }
}

function tokenUsageEvents(note: ThreadTokenUsageUpdatedNotification): AgentEvent[] {
  const total = note.tokenUsage.total;
  const events: AgentEvent[] = [
    {
      type: "usage",
      usage: {
        inputTokens: total.inputTokens,
        outputTokens: total.outputTokens,
        cacheReadTokens: total.cachedInputTokens,
        reasoningTokens: total.reasoningOutputTokens,
        totalTokens: total.totalTokens,
        contextWindow: note.tokenUsage.modelContextWindow ?? undefined,
      },
    },
  ];
  const context = buildContextWindow(note.tokenUsage.last.inputTokens, {
    reportedWindow: note.tokenUsage.modelContextWindow,
  });
  if (context) events.push({ type: "context", context });
  return events;
}

export function turnResult(turn: Turn): { result: ResultEvent; authFailed: boolean } {
  const subtype =
    turn.status === "completed" ? "success" : turn.status === "failed" ? "error" : "interrupted";
  return {
    result: {
      type: "result",
      subtype,
      isError: subtype === "error",
      text: subtype === "error" ? turn.error?.message : undefined,
      durationMs: turn.durationMs ?? undefined,
    },
    authFailed: isCodexAuthError(turn.error),
  };
}

/** Decode one app-server notification. */
export function decodeCodexNotification(method: string, params: unknown): CodexDecoded {
  const p = record(params);
  const codexTurnId = typeof p.turnId === "string" ? p.turnId : undefined;
  const base = { codexTurnId };
  switch (method) {
    case "item/agentMessage/delta":
      return { ...base, events: [{ type: "text_delta", text: String(p.delta ?? "") }] };
    case "item/reasoning/textDelta":
    case "item/reasoning/summaryTextDelta":
      return { ...base, events: [{ type: "thinking_delta", text: String(p.delta ?? "") }] };
    case "item/reasoning/summaryPartAdded":
      return { ...base, events: [{ type: "thinking_delta", text: "\n\n" }] };
    case "item/started":
      return { ...base, events: itemStarted((params as ItemNotification).item) };
    case "item/completed":
      return { ...base, events: itemCompleted((params as ItemNotification).item) };
    case "item/commandExecution/outputDelta":
      return {
        ...base,
        events: [{ type: "tool_output_delta", id: String(p.itemId), delta: String(p.delta ?? "") }],
      };
    case "thread/tokenUsage/updated":
      return { ...base, events: tokenUsageEvents(params as ThreadTokenUsageUpdatedNotification) };
    case "warning":
      return {
        ...base,
        events: [{ type: "warning", message: String(p.message ?? ""), kind: "general" }],
      };
    case "guardianWarning":
      return {
        ...base,
        events: [{ type: "warning", message: String(p.message ?? ""), kind: "guardian" }],
      };
    case "deprecationNotice":
      return {
        ...base,
        events: [{ type: "warning", message: String(p.summary ?? ""), kind: "deprecation" }],
      };
    case "configWarning":
      return {
        ...base,
        events: [{ type: "warning", message: String(p.summary ?? ""), kind: "config" }],
      };
    case "model/rerouted":
      return {
        ...base,
        events: [
          {
            type: "warning",
            message: `Model switched from ${String(p.fromModel)} to ${String(p.toModel)}.`,
            kind: "general",
          },
        ],
      };
    case "error": {
      const note = params as ErrorNotification;
      if (isCodexAuthError(note.error)) return { ...base, events: [], authFailed: true };
      const { code } = codexErrorCode(note.error.codexErrorInfo);
      return {
        ...base,
        events: [
          {
            type: "warning",
            message: note.error.message || "Codex reported an error.",
            kind: note.willRetry ? "retry" : "general",
            code,
          },
          ...(isCodexUsageLimit(note.error) ? [USAGE_LIMIT] : []),
        ],
      };
    }
    case "account/rateLimits/updated": {
      const snap = p.rateLimits;
      if (!snap || typeof snap !== "object") return { events: [] };
      return {
        events: [{ type: "rate_limits", limits: mapRateLimits(snap as RateLimitSnapshot) }],
      };
    }
    case "account/updated": {
      const note = params as AccountUpdatedNotification;
      return { events: [], authFailed: note.authMode === null };
    }
    case "turn/started": {
      const turn = record(p.turn);
      return { events: [], codexTurnId: typeof turn.id === "string" ? turn.id : undefined };
    }
    case "turn/completed": {
      const turn = p.turn as Turn;
      const { result, authFailed } = turnResult(turn);
      const events = isCodexUsageLimit(turn.error) ? [USAGE_LIMIT] : [];
      return { events, result, authFailed, codexTurnId: turn.id };
    }
    default:
      return { ...base, events: [{ type: "raw", provider: "codex", data: { method, params } }] };
  }
}

/*
 * Derived from rocky-proxy `claude-cli/src/normalize.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: trimmed to the box's event set; added `rate_limit_event` → `rate_limits` and
 * sign-in failure detection (`auth_required`); the result is returned separately so the driver
 * decides the single terminal event; optional fields are explicit for exactOptionalPropertyTypes.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { buildContextWindow } from "../core/context.js";
import type { AgentEvent, ResultEvent } from "../core/events.js";
import type { RateLimits, RateLimitWindow, Usage } from "../core/usage.js";
import type {
  AssistantMessage,
  AuthStatusMessage,
  ContentBlock,
  RateLimitEventMessage,
  RateLimitInfo,
  RawUsage,
  ResultMessage,
  StreamEventMessage,
  StreamMessage,
  SystemInitMessage,
  UserStreamMessage,
} from "./protocol.js";

export function mapUsage(raw: RawUsage | undefined, costUsd?: number): Usage | undefined {
  if (!raw && costUsd === undefined) return undefined;
  const parts = [
    raw?.input_tokens,
    raw?.output_tokens,
    raw?.cache_read_input_tokens,
    raw?.cache_creation_input_tokens,
  ];
  const total = parts.reduce<number | undefined>(
    (acc, n) => (n === undefined ? acc : (acc ?? 0) + n),
    undefined,
  );
  return {
    inputTokens: raw?.input_tokens,
    outputTokens: raw?.output_tokens,
    cacheReadTokens: raw?.cache_read_input_tokens,
    cacheCreationTokens: raw?.cache_creation_input_tokens,
    totalTokens: total,
    costUsd,
  };
}

function asBlocks(content: unknown): ContentBlock[] {
  return Array.isArray(content) ? (content as ContentBlock[]) : [];
}

function contextEvents(usage: RawUsage | undefined, model?: string): AgentEvent[] {
  if (!usage) return [];
  const used =
    (usage.input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0);
  const context = buildContextWindow(used, { model });
  return context ? [{ type: "context", context }] : [];
}

/**
 * Text the CLI shows when the user's sign-in is missing, expired or revoked. Matched against result
 * text, assistant text and stderr. Phrasing from Claude Code 2.1.x; re-check on version bumps.
 */
const AUTH_FAILURE_PATTERNS: readonly RegExp[] = [
  // Anthropic API 401s only: a toolhost 401 (expired turn token) must not look like a lost plan.
  /API Error: 401\b/i,
  /authentication[_ ]failed/i,
  /invalid (?:api key|bearer token|x-api-key)/i,
  /oauth token (?:has )?(?:expired|been revoked)/i,
  /not logged in/i,
  /please run \/login/i,
];

export function isClaudeAuthFailureText(text: string | undefined): boolean {
  if (!text) return false;
  return AUTH_FAILURE_PATTERNS.some((re) => re.test(text));
}

const WINDOW_BY_TYPE: Record<
  string,
  { key: "primary" | "secondary" | "weeklySonnet"; minutes: number; label: string }
> = {
  five_hour: { key: "primary", minutes: 300, label: "5h" },
  seven_day: { key: "secondary", minutes: 10_080, label: "weekly" },
  seven_day_sonnet: { key: "weeklySonnet", minutes: 10_080, label: "weekly-sonnet" },
};

/**
 * Map a `rate_limit_event`'s info into RateLimits.
 *
 * SPIKE: the unit of `utilization` is not documented. Anthropic's unified rate-limit headers carry
 * a 0..1 fraction, so values ≤ 1 are treated as fractions; anything larger is taken as a percent.
 */
export function mapRateLimitInfo(info: RateLimitInfo): RateLimits {
  const limits: RateLimits = { status: info.status };
  const slot = info.rateLimitType ? WINDOW_BY_TYPE[info.rateLimitType] : undefined;
  if (slot && typeof info.utilization === "number" && Number.isFinite(info.utilization)) {
    const pct = info.utilization <= 1 ? info.utilization * 100 : info.utilization;
    const window: RateLimitWindow = {
      usedPercent: Math.round(Math.min(100, Math.max(0, pct)) * 10) / 10,
      windowMinutes: slot.minutes,
      resetsAt: typeof info.resetsAt === "number" ? info.resetsAt : undefined,
      label: slot.label,
    };
    limits[slot.key] = window;
  }
  return limits;
}

/** What one stream message means for the turn. */
export interface Decoded {
  events: AgentEvent[];
  /** The CLI's turn result, when this message carried it. The driver emits the terminal. */
  result?: ResultEvent | undefined;
  /** The message says the user's sign-in failed. */
  authFailed?: boolean | undefined;
}

/**
 * Stateful per-turn decoder. Text and thinking come from `stream_event` deltas (we pass
 * `--include-partial-messages`), so the assembled `assistant` message contributes only tool calls.
 * Tool-input chunks carry only a block index, so the id announced by `content_block_start` is
 * remembered (blocks stream one at a time).
 */
export class ClaudeStreamDecoder {
  private current: { id: string; name: string } | null = null;

  decode(message: StreamMessage): Decoded {
    switch (message.type) {
      case "stream_event":
        return { events: this.decodeStreamEvent(message as StreamEventMessage) };
      case "system":
        return { events: decodeSystem(message as SystemInitMessage) };
      case "assistant":
        return decodeAssistant(message as AssistantMessage);
      case "user":
        return { events: decodeUser(message as UserStreamMessage) };
      case "result":
        return decodeResult(message as ResultMessage);
      case "rate_limit_event":
        return {
          events: [
            {
              type: "rate_limits",
              limits: mapRateLimitInfo((message as RateLimitEventMessage).rate_limit_info),
            },
          ],
        };
      case "auth_status": {
        const status = message as AuthStatusMessage;
        return {
          events: [{ type: "raw", provider: "claude", data: message }],
          authFailed: Boolean(status.error),
        };
      }
      default:
        return { events: [{ type: "raw", provider: "claude", data: message }] };
    }
  }

  private decodeStreamEvent(message: StreamEventMessage): AgentEvent[] {
    const event = message.event;
    switch (event.type) {
      case "content_block_start": {
        const block = event.content_block;
        if (
          block?.type === "tool_use" &&
          typeof block.id === "string" &&
          typeof block.name === "string"
        ) {
          this.current = { id: block.id, name: block.name };
          return [{ type: "tool_call_start", id: block.id, name: block.name }];
        }
        this.current = null;
        return [];
      }
      case "content_block_delta": {
        const delta = event.delta;
        if (!delta) return [];
        if (delta.type === "text_delta" && delta.text)
          return [{ type: "text_delta", text: delta.text }];
        if (delta.type === "thinking_delta" && delta.thinking) {
          return [{ type: "thinking_delta", text: delta.thinking }];
        }
        if (delta.type === "input_json_delta" && delta.partial_json && this.current) {
          return [{ type: "tool_input_delta", id: this.current.id, delta: delta.partial_json }];
        }
        return [];
      }
      case "content_block_stop":
        this.current = null;
        return [];
      default:
        return [];
    }
  }
}

function decodeSystem(message: SystemInitMessage): AgentEvent[] {
  if (message.subtype !== "init") return [{ type: "raw", provider: "claude", data: message }];
  return [
    {
      type: "session_init",
      sessionId: message.session_id,
      model: message.model,
      cwd: message.cwd,
      tools: message.tools,
      mcpServers: message.mcp_servers,
    },
  ];
}

function decodeAssistant(message: AssistantMessage): Decoded {
  const blocks = asBlocks(message.message.content);
  const toolCalls: AgentEvent[] = blocks
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ type: "tool_call", id: String(b.id), name: String(b.name), input: b.input }));
  const text = blocks
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n");
  const authFailed =
    message.error === "authentication_failed" ||
    message.error === "oauth_org_not_allowed" ||
    (message.error !== undefined && isClaudeAuthFailureText(text));
  return {
    events: [...toolCalls, ...contextEvents(message.message.usage, message.message.model)],
    authFailed,
  };
}

function decodeUser(message: UserStreamMessage): AgentEvent[] {
  return asBlocks(message.message.content)
    .filter((b) => b.type === "tool_result")
    .map((b) => ({
      type: "tool_result",
      id: String(b.tool_use_id),
      output: b.content,
      isError: b.is_error === true,
    }));
}

function decodeResult(message: ResultMessage): Decoded {
  const usage = mapUsage(message.usage, message.total_cost_usd);
  const success = message.subtype === "success" && !message.is_error;
  const errorText = message.result ?? message.errors?.join("\n");
  const result: ResultEvent = {
    type: "result",
    subtype: success ? "success" : "error",
    isError: !success,
    text: success ? message.result : errorText,
    usage,
    durationMs: message.duration_ms,
    numTurns: message.num_turns,
  };
  return {
    events: usage ? [{ type: "usage", usage }] : [],
    result,
    authFailed: !success && isClaudeAuthFailureText(errorText),
  };
}

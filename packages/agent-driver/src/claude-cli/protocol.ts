/*
 * Derived from rocky-proxy `claude-cli/src/protocol.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: added `rate_limit_event`, `auth_status` and the assistant `error` field;
 * dropped attachment and permission-suggestion shapes.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */

/**
 * Wire types for the `claude` binary in headless stream-json mode: newline-delimited JSON on
 * stdout/stdin with `--output-format stream-json --input-format stream-json`. Not the Agent SDK's
 * types (the SDK is a wrapper over this protocol, and Rift does not use it). Shapes cross-checked
 * against `@anthropic-ai/claude-agent-sdk` 0.3.183 type declarations; pinned CLI in versions.ts.
 */

export interface ContentBlock {
  type: string;
  [key: string]: unknown;
}

export interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface SystemInitMessage {
  type: "system";
  subtype: "init";
  session_id: string;
  model?: string;
  cwd?: string;
  tools?: string[];
  mcp_servers?: { name: string; status: string }[];
  apiKeySource?: string;
}

export interface SystemOtherMessage {
  type: "system";
  subtype: string;
  session_id?: string;
  [key: string]: unknown;
}

/** Assistant error kinds (Agent SDK `SDKAssistantMessageError`). */
export type AssistantErrorKind =
  | "authentication_failed"
  | "oauth_org_not_allowed"
  | "billing_error"
  | "rate_limit"
  | "overloaded"
  | "invalid_request"
  | "model_not_found"
  | "server_error"
  | "unknown"
  | "max_output_tokens";

export interface AssistantMessage {
  type: "assistant";
  message: { content?: unknown; usage?: RawUsage; model?: string };
  parent_tool_use_id?: string | null;
  error?: AssistantErrorKind | string;
}

export interface UserStreamMessage {
  type: "user";
  message: { content?: unknown };
  parent_tool_use_id?: string | null;
}

export interface ResultMessage {
  type: "result";
  subtype: string;
  result?: string;
  usage?: RawUsage;
  total_cost_usd?: number;
  duration_ms?: number;
  num_turns?: number;
  is_error: boolean;
  errors?: string[];
}

export interface StreamEventMessage {
  type: "stream_event";
  parent_tool_use_id?: string | null;
  event: {
    type?: string;
    index?: number;
    content_block?: { type?: string; id?: string; name?: string; input?: unknown };
    delta?: {
      type?: string;
      text?: string;
      thinking?: string;
      partial_json?: string;
      signature?: string;
    };
  };
}

/** Agent SDK `SDKRateLimitInfo`. `utilization` unit is unverified (see mapRateLimitInfo). */
export interface RateLimitInfo {
  status: "allowed" | "allowed_warning" | "rejected";
  resetsAt?: number;
  rateLimitType?: "five_hour" | "seven_day" | "seven_day_opus" | "seven_day_sonnet" | "overage";
  utilization?: number;
  [key: string]: unknown;
}

export interface RateLimitEventMessage {
  type: "rate_limit_event";
  rate_limit_info: RateLimitInfo;
  session_id?: string;
}

export interface AuthStatusMessage {
  type: "auth_status";
  isAuthenticating: boolean;
  output: string[];
  error?: string;
}

export type StreamMessage =
  | SystemInitMessage
  | SystemOtherMessage
  | AssistantMessage
  | UserStreamMessage
  | ResultMessage
  | StreamEventMessage
  | RateLimitEventMessage
  | AuthStatusMessage
  | { type: string; [key: string]: unknown };

// Control channel ---------------------------------------------------------------------------

/** The CLI asking permission for a tool call (`--permission-prompt-tool stdio`). */
export interface CanUseToolRequest {
  subtype: "can_use_tool";
  tool_name: string;
  input: Record<string, unknown>;
  tool_use_id?: string;
  title?: string;
}

export interface InboundControlRequest {
  type: "control_request";
  request_id: string;
  request: CanUseToolRequest | { subtype: string; [key: string]: unknown };
}

export interface InboundControlResponse {
  type: "control_response";
  response:
    | { subtype: "success"; request_id: string; response?: unknown }
    | { subtype: "error"; request_id: string; error?: string };
}

export interface ControlCancelRequest {
  type: "control_cancel_request";
  request_id: string;
}

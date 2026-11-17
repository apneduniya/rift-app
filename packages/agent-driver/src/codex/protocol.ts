/*
 * Derived from rocky-proxy `codex/src/protocol.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: a self-contained curated subset instead of the 585 vendored generated files.
 * Shapes re-checked against `codex app-server generate-ts` from codex-cli 0.162.1 (versions.ts).
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

// Lifecycle -------------------------------------------------------------------------------

export interface ClientInfo {
  name: string;
  title: string | null;
  version: string;
}

export interface InitializeCapabilities {
  experimentalApi: boolean;
  requestAttestation: boolean;
  mcpServerOpenaiFormElicitation?: boolean;
  optOutNotificationMethods?: string[] | null;
}

export interface InitializeParams {
  clientInfo: ClientInfo;
  capabilities: InitializeCapabilities | null;
}

export type AskForApproval = "untrusted" | "on-request" | "never";
export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface ThreadStartParams {
  model?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  /** Per-thread config overrides (dotted keys). SPIKE: confirm MCP + feature keys apply here. */
  config?: { [key: string]: JsonValue } | null;
  developerInstructions?: string | null;
  /** Replaces Codex's own instructions (a one-shot review's fixed prompt). */
  baseInstructions?: string | null;
  /** Nothing is saved: the thread can't be resumed later. */
  ephemeral?: boolean | null;
}

export interface ThreadResumeParams extends ThreadStartParams {
  threadId: string;
}

export interface Thread {
  id: string;
  cwd: string;
}

export interface ThreadStartResponse {
  thread: Thread;
  model: string;
  cwd: string;
}

export interface UserInputText {
  type: "text";
  text: string;
  text_elements: [];
}

/** A file on disk the model sees as an image (`localImage` in the app-server protocol). */
export interface UserInputLocalImage {
  type: "localImage";
  path: string;
}

export interface TurnStartParams {
  threadId: string;
  input: Array<UserInputText | UserInputLocalImage>;
  model?: string | null;
}

export type TurnStatus = "completed" | "interrupted" | "failed" | "inProgress";

export type CodexErrorInfo =
  string | { [variant: string]: { httpStatusCode?: number | null } | unknown };

export interface TurnError {
  message: string;
  codexErrorInfo: CodexErrorInfo | null;
  additionalDetails: string | null;
}

export interface Turn {
  id: string;
  status: TurnStatus;
  error: TurnError | null;
  durationMs: number | null;
}

/** `turn/start` returns the turn; its id is `turn.id` (rocky-proxy read a non-existent `turnId`). */
export interface TurnStartResponse {
  turn: Turn;
}

export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}

// Notifications ---------------------------------------------------------------------------

export interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface ThreadTokenUsageUpdatedNotification {
  threadId: string;
  turnId: string;
  tokenUsage: {
    total: TokenUsageBreakdown;
    last: TokenUsageBreakdown;
    modelContextWindow: number | null;
  };
}

export interface ErrorNotification {
  error: TurnError;
  willRetry: boolean;
  threadId: string;
  turnId: string;
}

/** The subset of `ThreadItem` variants the driver maps. Others pass through as raw. */
export type ThreadItem =
  | { type: "agentMessage"; id: string; text: string }
  | { type: "reasoning"; id: string }
  | {
      type: "commandExecution";
      id: string;
      command: string;
      cwd?: string | null;
      status: string;
      aggregatedOutput?: string | null;
      exitCode?: number | null;
      durationMs?: number | null;
    }
  | { type: "fileChange"; id: string; changes: unknown[]; status: string }
  | {
      type: "mcpToolCall";
      id: string;
      server: string;
      tool: string;
      arguments: unknown;
      status: string;
      result?: unknown;
      error?: unknown;
      durationMs?: number | null;
    }
  | {
      type: "dynamicToolCall";
      id: string;
      namespace: string | null;
      tool: string;
      arguments: unknown;
      status: string;
      success: boolean | null;
      contentItems: unknown;
      durationMs?: number | null;
    }
  | { type: "webSearch"; id: string; query?: string }
  | { type: string; id: string };

export interface ItemNotification {
  item: ThreadItem;
  threadId: string;
  turnId: string;
}

// Account / auth --------------------------------------------------------------------------

export type Account =
  | { type: "apiKey" }
  | { type: "chatgpt"; email: string | null; planType: string }
  | { type: "amazonBedrock" };

export interface GetAccountResponse {
  account: Account | null;
  requiresOpenaiAuth: boolean;
}

/** Only the device-code variant is ever requested (no API key, no browser callback, no tokens). */
export interface DeviceCodeLoginResponse {
  type: "chatgptDeviceCode";
  loginId: string;
  verificationUrl: string;
  userCode: string;
}

export interface AccountLoginCompletedNotification {
  loginId: string | null;
  success: boolean;
  error: string | null;
}

export interface AccountUpdatedNotification {
  authMode: string | null;
  planType: string | null;
}

export interface RateLimitWindowSnapshot {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

export interface RateLimitSnapshot {
  primary: RateLimitWindowSnapshot | null;
  secondary: RateLimitWindowSnapshot | null;
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
  planType: string | null;
}

export interface GetAccountRateLimitsResponse {
  rateLimits: RateLimitSnapshot;
}

// Server → client requests ----------------------------------------------------------------

/** Every server request method in codex-cli 0.162.1. The approval switch is exhaustive over it. */
export type ServerRequestMethod =
  | "item/commandExecution/requestApproval"
  | "item/fileChange/requestApproval"
  | "item/permissions/requestApproval"
  | "item/tool/requestUserInput"
  | "item/tool/call"
  | "mcpServer/elicitation/request"
  | "execCommandApproval"
  | "applyPatchApproval"
  | "attestation/generate"
  | "account/chatgptAuthTokens/refresh";

export interface ApprovalParams {
  threadId?: string;
  turnId?: string;
  itemId?: string;
  command?: string | null;
  reason?: string | null;
}

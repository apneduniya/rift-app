/*
 * Derived from rocky-proxy `codex/src/options.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: one locked-down configuration per turn (ADR-0016 §5). rocky-proxy mapped no
 * tool allowlist and left MCP to `config.toml`. Here the toolhost is injected as `mcp_servers.rift`
 * with the turn token read from an env var (never argv, never JSON-RPC), the shell, apps, plugins,
 * web search and memories are off, the sandbox is read-only and nothing asks for approval. The same
 * overrides go both into the per-thread `config` map and, as a fallback, into `-c` spawn flags.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { RIFT_MCP_SERVER } from "../core/policy.js";
import type { TurnRequest } from "../core/types.js";
import type { JsonValue, ThreadStartParams } from "./protocol.js";

/** The child env var holding the turn token; Codex reads it via `bearer_token_env_var`. */
export const TURN_TOKEN_ENV = "RIFT_TURN_TOKEN";

/** No shell, apps, plugins, web search or memory; read-only sandbox; nothing asks. */
const LOCKED_DOWN: Record<string, JsonValue> = {
  "features.shell_tool": false,
  "features.apps": false,
  "features.plugins": false,
  "features.remote_plugin": false,
  // ADR-0016 §5: the CLI's own memory is off; lasting memory goes through the toolhost.
  "features.memories": false,
  web_search: "disabled",
  sandbox_mode: "read-only",
  approval_policy: "never",
};

/**
 * A one-shot review (ADR-0036 amendment): the turn's lock-down, no MCP servers at all, and no
 * AGENTS.md (the agent may have written one).
 */
export function codexOneShotOverrides(): Record<string, JsonValue> {
  return { mcp_servers: {}, project_doc_max_bytes: 0, ...LOCKED_DOWN };
}

/**
 * Dotted config overrides for one turn.
 * SPIKE: confirm each key on the pinned Codex (`features.*` names from `codex features list` on
 * 0.162.1; `mcp_servers.<name>.enabled_tools` and `web_search` from the config reference).
 */
export function codexConfigOverrides(request: TurnRequest): Record<string, JsonValue> {
  const prefix = `mcp__${RIFT_MCP_SERVER}__`;
  const riftTools = request.allowedTools
    .filter((t) => t.startsWith(prefix))
    .map((t) => t.slice(prefix.length));
  const overrides: Record<string, JsonValue> = {
    [`mcp_servers.${RIFT_MCP_SERVER}.url`]: request.mcp.url,
    [`mcp_servers.${RIFT_MCP_SERVER}.bearer_token_env_var`]: TURN_TOKEN_ENV,
    // Codex binds the turn's tools without waiting for an optional server still connecting
    // ("omitting pending optional MCP server", 0.162.1): from a Boat box the toolhost's first
    // connection was slower than that, so the profile scan ran with no tools at all (live run,
    // 2026-10-18). Required: the turn waits for it (startup_timeout_sec) or fails visibly.
    [`mcp_servers.${RIFT_MCP_SERVER}.required`]: true,
    // Codex's own MCP approval would ask before any tool not marked read-only, and with
    // approval_policy "never" it refuses instead: every send_to_user failed ("MCP tool call
    // requires approval, but approval policy is never"; live run, 2026-10-18). Rift's action
    // policy (ADR-0010) decides in the toolhost, so Codex approves its calls to Rift.
    [`mcp_servers.${RIFT_MCP_SERVER}.default_tools_approval_mode`]: "approve",
    // Codex's default is 60 s per tool call; browser_open may start a browser VM and load a slow
    // booking page first (ADR-0033).
    [`mcp_servers.${RIFT_MCP_SERVER}.tool_timeout_sec`]: 120,
    ...LOCKED_DOWN,
  };
  if (riftTools.length > 0) overrides[`mcp_servers.${RIFT_MCP_SERVER}.enabled_tools`] = riftTools;
  return overrides;
}

/** `-c key=value` flags; values are TOML (JSON scalars and string arrays are valid TOML). */
export function codexConfigArgs(overrides: Record<string, JsonValue>): string[] {
  return Object.entries(overrides).flatMap(([key, value]) => [
    "-c",
    `${key}=${JSON.stringify(value)}`,
  ]);
}

/** `thread/start` / `thread/resume` params for one turn. */
export function buildThreadParams(
  request: TurnRequest,
  config: Record<string, JsonValue> | undefined,
): ThreadStartParams {
  return {
    cwd: request.cwd,
    approvalPolicy: "never",
    sandbox: "read-only",
    ...(request.model ? { model: request.model } : {}),
    ...(config ? { config } : {}),
  };
}

/*
 * Derived from rocky-proxy `claude-cli/src/options.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: one locked-down argv per box turn (ADR-0016 §5): `--max-turns`, setting
 * sources, a settings file with auto-memory off and deny rules, Bash/WebFetch/WebSearch disallowed,
 * an explicit allowlist, and an MCP config holding only the `rift` server with the turn token
 * (written to a 0600 file, never argv). Windows argv-length guard and agents/fork flags removed.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { DENIED_TOOLS, isDeniedTool, RIFT_MCP_SERVER } from "../core/policy.js";
import type { TurnRequest } from "../core/types.js";
import type { ClaudeArgFiles } from "./arg-files.js";

/** Headless stream-json + control protocol. */
export const BASE_ARGS: readonly string[] = [
  "--print",
  "--output-format",
  "stream-json",
  "--input-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--permission-prompt-tool",
  "stdio",
];

export interface ClaudeArgOptions {
  /**
   * `--setting-sources`. Default `project`: only the settings Rift writes into the member folder.
   * SPIKE: research suggested `""` (none); confirm it does not also stop CLAUDE.md loading.
   */
  settingSources?: string | undefined;
}

/** Settings layered on top via `--settings` (these still apply when setting sources are narrowed). */
export function buildClaudeSettings(): Record<string, unknown> {
  return {
    // ADR-0016 §5: the CLI's own memory is off (also CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 in env).
    autoMemoryEnabled: false,
    enableAllProjectMcpServers: false,
    permissions: { deny: [...DENIED_TOOLS] },
  };
}

/** The `--mcp-config` document: the toolhost only, authenticated with this turn's token. */
export function buildMcpConfig(mcp: TurnRequest["mcp"]): Record<string, unknown> {
  return {
    mcpServers: {
      [RIFT_MCP_SERVER]: {
        type: "http",
        url: mcp.url,
        headers: { Authorization: `Bearer ${mcp.turnToken}` },
      },
    },
  };
}

/** Build the `claude` argv for one turn. Secrets go to files owned by `files`. */
export function buildClaudeTurnArgs(
  request: TurnRequest,
  files: ClaudeArgFiles,
  options: ClaudeArgOptions = {},
): string[] {
  const allowed = request.allowedTools.filter((t) => !isDeniedTool(t));
  const args = [
    ...BASE_ARGS,
    "--max-turns",
    String(request.maxTurns),
    "--setting-sources",
    options.settingSources ?? "project",
    "--settings",
    files.write("settings.json", JSON.stringify(buildClaudeSettings())),
    "--mcp-config",
    files.write("mcp-config.json", JSON.stringify(buildMcpConfig(request.mcp))),
    "--strict-mcp-config",
    "--disallowedTools",
    DENIED_TOOLS.join(","),
  ];
  if (allowed.length > 0) args.push("--allowedTools", allowed.join(","));
  if (request.model) args.push("--model", request.model);
  if (request.resumeId) args.push("--resume", request.resumeId);
  return args;
}

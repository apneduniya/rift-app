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
import type { OneShotRequest, TurnRequest } from "../core/types.js";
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
  /**
   * Absolute directories the file tools must never touch: the CLI config dir (the user's sign-in)
   * and, from the box agent, other members' and group folders (ADR-0016 §1a). The per-turn
   * arg-file dir (the turn token) is always added. Deny rules win over `allowedTools`.
   */
  denyPaths?: readonly string[] | undefined;
}

/** File tools covered by path deny rules. */
const FILE_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write", "MultiEdit", "NotebookEdit"];

/**
 * `Read(//abs/dir/**)`: a leading `//` is Claude Code's absolute-path form in permission rules
 * (a single `/` is relative to the settings file). SPIKE: confirm on the pinned CLI.
 */
export function denyRulesForPaths(paths: readonly string[]): string[] {
  const rules: string[] = [];
  for (const raw of paths) {
    const dir = raw.replace(/\/+$/, "");
    if (!dir.startsWith("/")) continue;
    for (const tool of FILE_TOOLS) rules.push(`${tool}(/${dir}/**)`);
  }
  return rules;
}

/** Settings layered on top via `--settings` (these still apply when setting sources are narrowed). */
export function buildClaudeSettings(denyPaths: readonly string[] = []): Record<string, unknown> {
  return {
    // ADR-0016 §5: the CLI's own memory is off (also CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 in env).
    autoMemoryEnabled: false,
    enableAllProjectMcpServers: false,
    permissions: { deny: [...DENIED_TOOLS, ...denyRulesForPaths(denyPaths)] },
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
  // MCP config first, so the arg-file directory exists and can itself be denied in the settings.
  const mcpConfigFile = files.write("mcp-config.json", JSON.stringify(buildMcpConfig(request.mcp)));
  const denyPaths = [...(options.denyPaths ?? []), ...(files.directory ? [files.directory] : [])];
  const args = [
    ...BASE_ARGS,
    "--max-turns",
    String(request.maxTurns),
    "--setting-sources",
    options.settingSources ?? "project",
    "--settings",
    files.write("settings.json", JSON.stringify(buildClaudeSettings(denyPaths))),
    "--mcp-config",
    mcpConfigFile,
    "--strict-mcp-config",
    "--disallowedTools",
    DENIED_TOOLS.join(","),
  ];
  if (allowed.length > 0) args.push("--allowedTools", allowed.join(","));
  if (request.model) args.push("--model", request.model);
  if (request.resumeId) args.push("--resume", request.resumeId);
  return args;
}

/**
 * The `claude` argv for a one-shot review (ADR-0036 amendment): no tools (`--tools ""`), no MCP
 * servers (an empty strict config), no setting sources (so no CLAUDE.md from the folder, which the
 * agent can write), nothing saved, one turn. The system prompt goes in a file, the user text on
 * stdin. The same deny rules as a turn, in case a tool slipped through.
 */
export function buildClaudeOneShotArgs(
  request: OneShotRequest,
  files: ClaudeArgFiles,
  options: Pick<ClaudeArgOptions, "denyPaths"> = {},
): string[] {
  const mcpConfigFile = files.write("mcp-config.json", JSON.stringify({ mcpServers: {} }));
  const denyPaths = [...(options.denyPaths ?? []), ...(files.directory ? [files.directory] : [])];
  return [
    ...BASE_ARGS,
    "--max-turns",
    "1",
    "--setting-sources",
    "",
    "--settings",
    files.write("settings.json", JSON.stringify(buildClaudeSettings(denyPaths))),
    "--mcp-config",
    mcpConfigFile,
    "--strict-mcp-config",
    "--tools",
    "",
    "--disallowedTools",
    DENIED_TOOLS.join(","),
    "--no-session-persistence",
    "--system-prompt-file",
    files.write("system.txt", request.system),
    "--model",
    request.model,
  ];
}

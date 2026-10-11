import { isAbsolute } from "node:path";
import type { TurnRequest } from "./types.js";

/** Built-in tools that never run in a box (ADR-0016 §5). Web goes through the toolhost. */
export const DENIED_TOOLS: readonly string[] = ["Bash", "WebFetch", "WebSearch"];

/** The only MCP server a turn may reach. */
export const RIFT_MCP_SERVER = "rift";

export const MAX_TURNS_LIMIT = 100;
export const MAX_WALL_CLOCK_MS = 30 * 60_000;

/** `Bash`, `Bash(ls:*)`, `bash` all name a denied tool. */
export function isDeniedTool(tool: string): boolean {
  const name = tool.split("(")[0]?.trim().toLowerCase() ?? "";
  return DENIED_TOOLS.some((d) => d.toLowerCase() === name);
}

function isAllowedMcpUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  // Plain http only to a local toolhost (tests, local dev).
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** Returns a reason when the request breaks the box rules, else `undefined`. */
export function validateTurnRequest(req: TurnRequest): string | undefined {
  if (typeof req.turnId !== "string" || req.turnId.trim() === "") return "turnId is required";
  if (typeof req.prompt !== "string" || req.prompt.trim() === "") return "prompt is required";
  if (req.mode !== "queue" && req.mode !== "steer") return "mode must be queue or steer";
  if (typeof req.cwd !== "string" || !isAbsolute(req.cwd)) return "cwd must be an absolute path";
  if (req.resumeId !== undefined && !/^[\w.:-]{1,128}$/.test(req.resumeId)) {
    return "resumeId has an unexpected format";
  }
  if (!isAllowedMcpUrl(req.mcp.url)) return "mcp.url must be https (or http to localhost)";
  if (!/^[\x21-\x7e]{1,4096}$/.test(req.mcp.turnToken)) return "mcp.turnToken is malformed";
  if (!Array.isArray(req.allowedTools)) return "allowedTools must be a list";
  const denied = req.allowedTools.find(isDeniedTool);
  if (denied !== undefined) return `tool ${denied} is never allowed in a box`;
  const foreignMcp = req.allowedTools.find(
    (t) => t.startsWith("mcp__") && !t.startsWith(`mcp__${RIFT_MCP_SERVER}__`),
  );
  if (foreignMcp !== undefined) return `tool ${foreignMcp} is not on the rift MCP server`;
  if (!Number.isInteger(req.maxTurns) || req.maxTurns < 1 || req.maxTurns > MAX_TURNS_LIMIT) {
    return `maxTurns must be an integer from 1 to ${MAX_TURNS_LIMIT}`;
  }
  if (
    !Number.isInteger(req.wallClockMs) ||
    req.wallClockMs < 1 ||
    req.wallClockMs > MAX_WALL_CLOCK_MS
  ) {
    return `wallClockMs must be an integer from 1 to ${MAX_WALL_CLOCK_MS}`;
  }
  return undefined;
}

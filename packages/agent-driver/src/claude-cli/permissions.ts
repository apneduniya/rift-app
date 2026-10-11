/*
 * Derived from rocky-proxy `claude-cli/src/permissions.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: no "always allow" rule persistence; denied tools are refused before the
 * handler is asked.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import type {
  PermissionDecision,
  PermissionHandler,
  PermissionRequest,
} from "../core/permissions.js";
import { isDeniedTool } from "../core/policy.js";
import type { CanUseToolRequest } from "./protocol.js";
import type { CanUseToolHandler } from "./transport.js";

const FILE_EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function toRequest(req: CanUseToolRequest): PermissionRequest {
  return {
    id: req.tool_use_id ?? req.tool_name,
    kind: FILE_EDIT_TOOLS.has(req.tool_name) ? "file_change" : "tool",
    toolName: req.tool_name,
    input: req.input,
    title: req.title,
  };
}

/** Answer the CLI's `can_use_tool` control requests. The CLI needs `updatedInput` on allow. */
export function buildCanUseTool(handler: PermissionHandler): CanUseToolHandler {
  return async (req) => {
    const toolUseID = req.tool_use_id;
    const decision: PermissionDecision = isDeniedTool(req.tool_name)
      ? { behavior: "deny", message: `${req.tool_name} is not available.` }
      : await handler(toRequest(req));
    if (decision.behavior === "deny") {
      return {
        behavior: "deny",
        message: decision.message ?? "Not allowed in this turn.",
        ...(decision.interrupt !== undefined ? { interrupt: decision.interrupt } : {}),
        ...(toolUseID ? { toolUseID } : {}),
      };
    }
    return {
      behavior: "allow",
      updatedInput: decision.updatedInput ?? req.input,
      ...(toolUseID ? { toolUseID } : {}),
    };
  };
}

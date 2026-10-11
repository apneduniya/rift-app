/*
 * Derived from rocky-proxy `codex/src/approvals.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: a box has no person at the keyboard, so escalations, user-input questions and
 * MCP elicitations are always declined; command and patch approvals go to the permission handler
 * (deny by default). Exhaustive over the curated method list; every branch returns a valid reply so
 * a turn never hangs on an unanswered request.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { TransportError } from "../core/errors.js";
import type { PermissionDecision, PermissionHandler } from "../core/permissions.js";
import type { ApprovalParams, ServerRequestMethod } from "./protocol.js";

function approvalDecision(decision: PermissionDecision): "accept" | "decline" | "cancel" {
  if (decision.behavior === "deny") return decision.interrupt ? "cancel" : "decline";
  return "accept";
}

function legacyDecision(decision: PermissionDecision): "approved" | "denied" | "abort" {
  if (decision.behavior === "deny") return decision.interrupt ? "abort" : "denied";
  return "approved";
}

export async function handleCodexServerRequest(
  method: string,
  params: unknown,
  handler: PermissionHandler,
): Promise<unknown> {
  const p = (typeof params === "object" && params !== null ? params : {}) as ApprovalParams;
  const m = method as ServerRequestMethod;
  switch (m) {
    case "item/commandExecution/requestApproval":
      return {
        decision: approvalDecision(
          await handler({
            id: p.itemId ?? "command",
            kind: "command",
            toolName: "shell",
            input: { command: p.command },
            title: p.reason ?? undefined,
          }),
        ),
      };
    case "item/fileChange/requestApproval":
      return {
        decision: approvalDecision(
          await handler({
            id: p.itemId ?? "patch",
            kind: "file_change",
            toolName: "apply_patch",
            input: {},
            title: p.reason ?? undefined,
          }),
        ),
      };
    case "execCommandApproval":
    case "applyPatchApproval":
      return {
        decision: legacyDecision(
          await handler({
            id: "legacy",
            kind: m === "execCommandApproval" ? "command" : "file_change",
            toolName: m === "execCommandApproval" ? "shell" : "apply_patch",
            input: { command: p.command },
          }),
        ),
      };
    case "item/permissions/requestApproval":
      // Never widen the sandbox from inside a box: grant nothing, for this turn only.
      return { permissions: {}, scope: "turn" };
    case "item/tool/requestUserInput":
      return { answers: {} };
    case "mcpServer/elicitation/request":
      return { action: "decline", content: null, _meta: null };
    case "item/tool/call":
      return {
        contentItems: [{ type: "inputText", text: "No client-side tools are available." }],
        success: false,
      };
    case "attestation/generate":
      throw new TransportError("Attestation is not supported (requestAttestation is false).");
    case "account/chatgptAuthTokens/refresh":
      // Rift never hands tokens to Codex (no chatgptAuthTokens login), so it has none to refresh.
      throw new TransportError("Token refresh is not supported; sign in through Codex itself.");
    default: {
      const unhandled: never = m;
      throw new TransportError(`Unhandled Codex server request: ${String(unhandled)}`);
    }
  }
}

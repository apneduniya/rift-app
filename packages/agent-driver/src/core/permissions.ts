/*
 * Derived from rocky-proxy `core/src/permissions.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: trimmed; "always allow" rules removed (a box never persists permission rules).
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */

/**
 * A CLI asking to run something that was not pre-approved. In a box the answer is almost always
 * "no": the allowlist is decided per turn and outward actions go through the toolhost's action
 * policy (ADR-0010), not through CLI permission prompts.
 */
export interface PermissionRequest {
  /** Claude tool_use id / Codex item id. */
  id: string;
  kind: "tool" | "command" | "file_change" | "user_input" | "escalation";
  toolName: string;
  input: unknown;
  title?: string | undefined;
}

export type PermissionDecision =
  | { behavior: "allow"; updatedInput?: Record<string, unknown> | undefined }
  | { behavior: "deny"; message?: string | undefined; interrupt?: boolean | undefined };

export type PermissionHandler = (
  request: PermissionRequest,
) => Promise<PermissionDecision> | PermissionDecision;

/** Default: deny everything that asks. */
export const denyAll: PermissionHandler = () => ({
  behavior: "deny",
  message: "Not allowed in this turn. Use the rift tools instead.",
});

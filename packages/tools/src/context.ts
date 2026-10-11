import type { Database } from "@rift/db";
import type { TurnClaims } from "./turn-token.js";

/** A message from the user that triggered this turn; used for grounding checks (ADR-0008). */
export interface TriggerMessage {
  id: string;
  text: string;
  /** Sent by the verified user in a 1:1 chat (not a forward, not a group). */
  fromUser: boolean;
}

/** Everything a tool may know about the call. Built by the toolhost from a verified turn token. */
export interface ToolContext {
  db: Database;
  claims: TurnClaims;
  now: Date;
  /** The user's IANA time zone. */
  timeZone: string;
  triggers: readonly TriggerMessage[];
  /** Receipts collected this turn ("Saved: …"), appended by `send_to_user` (ADR-0008). */
  receipts: string[];
}

/** Tool results are written for the model: what happened, or what failed and what to try. */
export type ToolResult = { ok: true; data: unknown } | { ok: false; error: string };

export const ok = (data: unknown): ToolResult => ({ ok: true, data });
export const fail = (error: string): ToolResult => ({ ok: false, error });

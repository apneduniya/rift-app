import type { Database } from "@rift/db";
import type { TurnClaims } from "./turn-token.js";

/**
 * Runs an app action for a user through the connector (Composio in the toolhost, ADR-0019). Keys
 * and the user's tokens never reach the tool; only the action's result data.
 */
export interface AppsClient {
  execute(
    userId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: true; data: unknown } | { ok: false; error: string; notConnected?: boolean }>;
}

/** A message from the user that triggered this turn; used for grounding checks (ADR-0008). */
export interface TriggerMessage {
  id: string;
  text: string;
  /** Sent by the verified user in a 1:1 chat (not a forward, not a group). */
  fromUser: boolean;
  /** The channel's id for it, so a group reply can quote it. */
  channelMessageId?: string;
  /** An emoji reaction rather than a message: nothing to quote or react to. */
  reaction?: boolean;
  /** The new text of an edited message: the channel id of the original it changed. */
  revisionOf?: string;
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
  /** Routine runs: the capabilities the user's routine was approved for (ADR-0010 §3). */
  manifest?: readonly string[];
  /** App connector; absent when no connector is configured. */
  apps?: AppsClient;
  /** Base URL for page links, e.g. https://p.rift.example.com (updates-and-pages §3.9). */
  pageBaseUrl?: string;
  /** A signed one-tap link to connect an app for this user and chat; absent = not available. */
  connectLink?: (app: string) => string;
}

/** Tool results are written for the model: what happened, or what failed and what to try. */
export type ToolResult = { ok: true; data: unknown } | { ok: false; error: string };

export const ok = (data: unknown): ToolResult => ({ ok: true, data });
export const fail = (error: string): ToolResult => ({ ok: false, error });

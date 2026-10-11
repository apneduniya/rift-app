import type { GrantKind } from "./capabilities.js";
import { DAY, HOUR } from "./grants.js";

export const ONCE_TTL = 24 * HOUR;
export const CHAT_IDLE_TTL = 2 * HOUR;
export const TASK_MAX_TTL = 24 * HOUR;
export const STANDING_TTL = 90 * DAY;

export interface ExpiryInput {
  now: number;
  /** Chat grants: last message in the conversation. Defaults to `now`. */
  lastMessageAt?: number;
  /** Task grants: when the task ends, if known. */
  taskEndsAt?: number;
  /** Time-window grants: the end the user stated ("this weekend"). Required for that kind. */
  statedUntil?: number;
  /** Household grants: the user explicitly chose a non-expiring grant. */
  householdNonExpiring?: boolean;
}

/**
 * Default `expiresAt` per grant kind (§2 table). `null` = no fixed expiry; such grants still
 * lapse after 90 days unused, and routine grants are additionally bound to the routine version.
 */
export function defaultGrantExpiry(kind: GrantKind, input: ExpiryInput): number | null {
  const { now } = input;
  switch (kind) {
    case "once":
      return now + ONCE_TTL;
    case "chat":
      return (input.lastMessageAt ?? now) + CHAT_IDLE_TTL;
    case "task":
      return Math.min(input.taskEndsAt ?? Number.POSITIVE_INFINITY, now + TASK_MAX_TTL);
    case "recipient":
    case "domain":
    case "site":
      return now + STANDING_TTL;
    case "household":
      return input.householdNonExpiring === true ? null : now + STANDING_TTL;
    case "routine":
    case "calendar":
      return null;
    case "time_window":
      if (input.statedUntil === undefined || input.statedUntil <= now) {
        throw new RangeError("time_window grants need a stated end in the future");
      }
      return input.statedUntil;
  }
}

/** "This chat" grants slide: 2 h after the last message. */
export function chatGrantExpiry(lastMessageAt: number): number {
  return lastMessageAt + CHAT_IDLE_TTL;
}

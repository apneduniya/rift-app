import { isJidGroup, toNumber, type WAMessage } from "baileys";
import type { InboundEvent } from "../types.js";

/**
 * Who may reach Rift on this number. With `allowedSenders` set (allowlist mode, used when the
 * number is a developer's own phone), only those E.164 senders get through, and group messages
 * only when the group is also in `allowedGroups`. `null` means open: anyone (the normal Rift
 * number, where unknown senders get the setup script).
 */
export interface InboundPolicy {
  allowedSenders: ReadonlySet<string> | null;
  allowedGroups: ReadonlySet<string>;
}

export const OPEN_POLICY: InboundPolicy = { allowedSenders: null, allowedGroups: new Set() };

export type DropReason =
  /** Sent from the paired account itself (another of its devices, or Rift's own sends). */
  | "from_me"
  /** Older than this socket's connect time: history or offline backlog, never processed. */
  | "stale"
  | "group_not_allowed"
  | "sender_not_allowed"
  /** WhatsApp gave only a LID that Baileys can't map to a phone number yet; can't be allowlisted. */
  | "unmapped_lid";

/**
 * Checks on the raw message, before it is normalised or anything else happens to it. `notBefore`
 * is the socket's connect time in Unix seconds.
 */
export function preFilter(
  msg: WAMessage,
  notBefore: number,
  policy: InboundPolicy,
): DropReason | null {
  if (msg.key.fromMe) return "from_me";
  const ts = msg.messageTimestamp == null ? 0 : toNumber(msg.messageTimestamp);
  if (!(ts >= notBefore)) return "stale";
  const chat = msg.key.remoteJid ?? "";
  if (policy.allowedSenders && isJidGroup(chat) && !policy.allowedGroups.has(chat)) {
    return "group_not_allowed";
  }
  return null;
}

/**
 * Checks on the normalised event. In allowlist mode the sender must be listed, in groups too;
 * a sender WhatsApp only identified by an unmapped LID can't be matched, so it is dropped.
 */
export function postFilter(event: InboundEvent, policy: InboundPolicy): DropReason | null {
  if (!policy.allowedSenders) return null;
  if (event.groupId && !policy.allowedGroups.has(event.groupId)) return "group_not_allowed";
  if (event.fromKind === "lid") return "unmapped_lid";
  if (!policy.allowedSenders.has(event.from)) return "sender_not_allowed";
  return null;
}

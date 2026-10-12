import type { InboundPolicy, SendDecision, SendTarget } from "@rift/channels";
import { z } from "zod";

/** Thrown when the gateway must not start; the message says why and what to set. */
export class WhatsAppConfigError extends Error {
  override readonly name = "WhatsAppConfigError";
}

const E164 = /^\+\d{6,15}$/;
const GROUP_JID = /^\d{6,32}(-\d+)?@g\.us$/;

/** Comma-separated list; spaces, dashes and brackets inside numbers are ignored. */
const list = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");

const envSchema = z.object({
  WA_ALLOWED_SENDERS: z.string().optional(),
  WA_ALLOWED_GROUPS: z.string().optional(),
  WA_OPEN: z.string().optional(),
});

/**
 * Who may reach Rift over real WhatsApp. `WA_ALLOWED_SENDERS` (E.164, comma-separated) turns on
 * allowlist mode; groups then need `WA_ALLOWED_GROUPS` (group JIDs) as well. Without an allowlist
 * the gateway refuses to start unless `WA_OPEN=1` says, explicitly, that anyone may write in:
 * a developer's own number must never answer their contacts by accident. Values are never echoed.
 */
export function whatsAppPolicyFromEnv(env: Readonly<Record<string, string | undefined>>): {
  policy: InboundPolicy;
  open: boolean;
} {
  const parsed = envSchema.parse(env);
  const senders = list(parsed.WA_ALLOWED_SENDERS).map((s) => s.replace(/[\s()-]/g, ""));
  const groups = list(parsed.WA_ALLOWED_GROUPS);
  const badSenders = senders.filter((s) => !E164.test(s)).length;
  if (badSenders > 0) {
    throw new WhatsAppConfigError(
      `WA_ALLOWED_SENDERS has ${badSenders} entr${badSenders === 1 ? "y" : "ies"} that are not E.164 numbers (+<country code><number>)`,
    );
  }
  const badGroups = groups.filter((g) => !GROUP_JID.test(g)).length;
  if (badGroups > 0) {
    throw new WhatsAppConfigError(
      `WA_ALLOWED_GROUPS has ${badGroups} entr${badGroups === 1 ? "y" : "ies"} that are not group ids (<digits>@g.us)`,
    );
  }
  if (senders.length > 0) {
    return {
      policy: { allowedSenders: new Set(senders), allowedGroups: new Set(groups) },
      open: false,
    };
  }
  if (parsed.WA_OPEN === "1") {
    return { policy: { allowedSenders: null, allowedGroups: new Set() }, open: true };
  }
  throw new WhatsAppConfigError(
    "WA_DRIVER=baileys needs WA_ALLOWED_SENDERS (comma-separated E.164 numbers that may message Rift) " +
      "or WA_OPEN=1 (anyone may message Rift: only for a dedicated Rift number). Refusing to start so a " +
      "personal number never answers its contacts. See docs/engineering/whatsapp-live.md.",
  );
}

/**
 * Outbound defence in depth for allowlist mode: on top of reply-first, Rift may only message
 * allowlisted people and groups, even ones that messaged this number before.
 */
export function allowlistedOnly(
  policy: InboundPolicy,
  canMessage: (target: SendTarget) => Promise<SendDecision>,
): (target: SendTarget) => Promise<SendDecision> {
  const senders = policy.allowedSenders;
  if (!senders) return canMessage;
  return async (target) => {
    const listed = target.groupId
      ? policy.allowedGroups.has(target.groupId)
      : senders.has(target.to);
    if (!listed) return { allowed: false, reason: "not_allowlisted" };
    return canMessage(target);
  };
}

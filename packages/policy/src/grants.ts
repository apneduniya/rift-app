import { z } from "zod";
import {
  CapabilitySchema,
  GrantKindSchema,
  capabilitySpec,
  grantKindAllowed,
  type Capability,
  type GrantKind,
} from "./capabilities.js";
import { type ActionScope, emailDomain, normaliseRecipient, normaliseSite } from "./scope.js";

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

/** Unused grants expire after 90 days (§5). Applied to every grant kind. */
export const UNUSED_GRANT_TTL = 90 * DAY;

export const GrantTargetSchema = z.strictObject({
  recipients: z.array(z.string().min(1)).optional(),
  domain: z.string().min(1).optional(),
  site: z.string().min(1).optional(),
  calendar: z.string().min(1).optional(),
  group: z.string().min(1).optional(),
});
export type GrantTarget = z.infer<typeof GrantTargetSchema>;

export const ContentBoundsSchema = z.strictObject({
  templateId: z.string().min(1).optional(),
  topic: z.string().min(1).optional(),
  maxRecipients: z.number().int().positive().optional(),
  noAttachments: z.boolean().optional(),
  /** The action may reach nobody (no recipients, e.g. guests on an event). */
  noRecipients: z.boolean().optional(),
});
export type ContentBounds = z.infer<typeof ContentBoundsSchema>;

/** Imported or inferred facts never create grants, so there is no `import` source. */
export const GrantSourceSchema = z.enum(["card", "chat", "portal", "routine"]);

/** A grant row (§2), checked at execution. Keys on capability + scope, never tool names. */
export const GrantSchema = z.strictObject({
  id: z.string().min(1),
  capability: CapabilitySchema,
  kind: GrantKindSchema,
  account: z.string().min(1).optional(),
  target: GrantTargetSchema,
  /** What the grant is bound to: a chat, task, routine version or exact action hash. */
  chatId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  routineId: z.string().min(1).optional(),
  routineVersion: z.number().int().nonnegative().optional(),
  actionHash: z.string().min(1).optional(),
  contentBounds: ContentBoundsSchema.optional(),
  createdAt: z.number(),
  /** `null` = no fixed expiry (still subject to the 90-day unused rule). */
  expiresAt: z.number().nullable(),
  lastUsedAt: z.number().optional(),
  maxUses: z.number().int().positive().optional(),
  uses: z.number().int().nonnegative(),
  createdVia: GrantSourceSchema,
  sourceApprovalId: z.string().min(1).optional(),
  revoked: z.boolean(),
});
export type Grant = z.infer<typeof GrantSchema>;

export interface GrantQuery {
  capability: Capability;
  scope: ActionScope;
  now: number;
  chatId?: string | undefined;
  taskId?: string | undefined;
  routineId?: string | undefined;
  routineVersion?: number | undefined;
  actionHash?: string | undefined;
}

export type GrantMismatch =
  | "capability"
  | "kind_not_allowed"
  | "revoked"
  | "expired"
  | "unused_too_long"
  | "uses_exhausted"
  | "account"
  | "binding"
  | "target"
  | "content_bounds";

/** Only these kinds may have no fixed expiry (§2); any other kind with `null` is treated as expired. */
const MAY_NOT_EXPIRE: ReadonlySet<GrantKind> = new Set<GrantKind>([
  "household",
  "routine",
  "calendar",
]);

export function isGrantLive(grant: Grant, now: number): GrantMismatch | undefined {
  if (grant.revoked) return "revoked";
  if (grant.expiresAt === null && !MAY_NOT_EXPIRE.has(grant.kind)) return "expired";
  if (grant.expiresAt !== null && now >= grant.expiresAt) return "expired";
  // Once = single use, whatever maxUses says.
  if (grant.kind === "once" && grant.uses >= 1) return "uses_exhausted";
  if (now >= (grant.lastUsedAt ?? grant.createdAt) + UNUSED_GRANT_TTL) return "unused_too_long";
  if (grant.maxUses !== undefined && grant.uses >= grant.maxUses) return "uses_exhausted";
  return undefined;
}

function bindingMatches(grant: Grant, q: GrantQuery): boolean {
  switch (grant.kind) {
    case "once":
      return grant.actionHash !== undefined && grant.actionHash === q.actionHash;
    case "chat":
      return grant.chatId !== undefined && grant.chatId === q.chatId;
    case "task":
      return grant.taskId !== undefined && grant.taskId === q.taskId;
    case "routine":
      return (
        grant.routineId !== undefined &&
        grant.routineId === q.routineId &&
        grant.routineVersion !== undefined &&
        grant.routineVersion === q.routineVersion
      );
    default:
      return true;
  }
}

/**
 * Whether a grant's target covers the action's scope. An empty or missing action target never
 * matches a scoped capability (no vacuous "all of zero recipients" match).
 */
export function targetCovers(
  capability: Capability,
  kind: GrantKind,
  target: GrantTarget,
  scope: ActionScope,
): boolean {
  const s = capabilitySpec(capability);
  switch (s.scopeTarget) {
    case "none":
      return true;
    case "recipients": {
      const rs = scope.recipients ?? [];
      if (rs.length === 0) return false;
      if (kind === "domain") {
        const d = target.domain?.trim().toLowerCase();
        return d !== undefined && rs.every((r) => emailDomain(r) === d);
      }
      const allowed = new Set((target.recipients ?? []).map(normaliseRecipient));
      return rs.every((r) => allowed.has(normaliseRecipient(r)));
    }
    case "site": {
      const a = scope.site === undefined ? undefined : normaliseSite(scope.site);
      const g = target.site === undefined ? undefined : normaliseSite(target.site);
      return a !== undefined && a === g;
    }
    case "calendar":
      return scope.calendar !== undefined && scope.calendar === target.calendar;
    case "group":
      return scope.group !== undefined && scope.group === target.group;
  }
}

export function contentBoundsHold(bounds: ContentBounds | undefined, scope: ActionScope): boolean {
  if (bounds === undefined) return true;
  if (bounds.templateId !== undefined && bounds.templateId !== scope.templateId) return false;
  if (bounds.topic !== undefined && bounds.topic !== scope.topic) return false;
  if (
    bounds.maxRecipients !== undefined &&
    (scope.recipients ?? []).length > bounds.maxRecipients
  ) {
    return false;
  }
  if (bounds.noAttachments === true && (scope.attachments ?? 0) > 0) return false;
  if (bounds.noRecipients === true && (scope.recipients ?? []).length > 0) return false;
  return true;
}

/** Explains why a grant does not cover a query, or returns undefined if it does. */
export function grantMismatch(grant: Grant, q: GrantQuery): GrantMismatch | undefined {
  if (grant.capability !== q.capability) return "capability";
  if (!grantKindAllowed(grant.capability, grant.kind)) return "kind_not_allowed";
  const dead = isGrantLive(grant, q.now);
  if (dead !== undefined) return dead;
  if (q.scope.account !== undefined && grant.account !== q.scope.account) return "account";
  if (!bindingMatches(grant, q)) return "binding";
  // A once grant is bound to the exact action hash, which already fixes the target.
  if (grant.kind !== "once" && !targetCovers(grant.capability, grant.kind, grant.target, q.scope)) {
    return "target";
  }
  if (!contentBoundsHold(grant.contentBounds, q.scope)) return "content_bounds";
  return undefined;
}

const KIND_PRIORITY: readonly GrantKind[] = [
  "once",
  "chat",
  "task",
  "routine",
  "time_window",
  "recipient",
  "household",
  "calendar",
  "site",
  "domain",
];

/** The narrowest live grant covering the query, if any. */
export function findMatchingGrant(
  grants: readonly Grant[],
  q: GrantQuery,
  kinds?: ReadonlySet<GrantKind>,
): Grant | undefined {
  const matches = grants.filter(
    (g) => (kinds === undefined || kinds.has(g.kind)) && grantMismatch(g, q) === undefined,
  );
  matches.sort(
    (a, b) =>
      KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || a.id.localeCompare(b.id),
  );
  return matches[0];
}

export interface CoveredAction {
  /** The approval whose yes, by design, also covers this one follow-up action. */
  approvalId: string;
  capability: Capability;
  /** The follow-up's account (from its scope); a different account never matches. */
  account?: string | undefined;
  /** Hash of the follow-up's exact tool and prepared arguments. */
  actionHash: string;
  createdAt: number;
  expiresAt: number;
  /** 1 once the follow-up ran (the caller records it): then it never matches again. */
  uses?: number;
}

/**
 * "Covered by approval X" (ADR-0010 as built 2026-10-18). Some yeses, by design, also authorise
 * exactly one later follow-up the person was told about on the card or ask: a handover's yes covers
 * removing that one event from the asker's own calendar once the other person accepts, and the
 * owner's "Give it" to someone's "I'll take it" (recorded as their approval) covers removing that
 * one event from the owner's own calendar. Code that
 * has checked the binding (this approval, this event, this account) derives a once grant for the
 * follow-up's exact action hash, so `decide` treats it like any card's yes (`approvedOnce`): no
 * other action, account or capability matches, it works once, and the hard lines still apply.
 */
export function coveredByApproval(c: CoveredAction): Grant {
  return {
    id: `${c.approvalId}:covered`,
    capability: c.capability,
    kind: "once",
    ...(c.account === undefined ? {} : { account: c.account }),
    target: {},
    actionHash: c.actionHash,
    // The follow-up was named as touching only the person's own data: anyone on it now
    // (guests on the event) needs their own card.
    contentBounds: { noRecipients: true },
    createdAt: c.createdAt,
    expiresAt: c.expiresAt,
    uses: c.uses ?? 0,
    createdVia: "card",
    sourceApprovalId: c.approvalId,
    revoked: false,
  };
}

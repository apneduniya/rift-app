// Test-only fixtures. All people, addresses and sites are fictional.
import { type Capability, capabilitySpec } from "../capabilities.js";
import type { DecisionContext, ManifestEntry } from "../context.js";
import { type Mode, type PolicyDescriptor } from "../descriptor.js";
import { DAY, type Grant } from "../grants.js";
import type { ActionScope } from "../scope.js";

export const NOW = Date.UTC(2026, 9, 12, 9, 0, 0);
export const ACCOUNT = "you@example.com";
export const MS_TAN = "ms.tan@school.example.com";
export const SPOUSE = "spouse@example.com";
export const STRANGER = "someone@elsewhere.example.net";
export const SITE = "https://portal.school.example.com";
export const FAMILY_CAL = "cal-family";
export const FAMILY_GROUP = "group-family";

export interface Args {
  scope: ActionScope;
}

/** Default scope per capability so every capability can be exercised generically. */
export function scopeFor(capability: Capability): ActionScope {
  switch (capabilitySpec(capability).scopeTarget) {
    case "recipients":
      return { account: ACCOUNT, recipients: [MS_TAN] };
    case "site":
      return { site: SITE };
    case "calendar":
      return { calendar: FAMILY_CAL };
    case "group":
      return { group: FAMILY_GROUP };
    case "none":
      return {};
  }
}

const ALL_MODES: Mode[] = ["do_it", "draft_for_me", "just_tell_me"];

/** A descriptor matching the capability's vocabulary entry; scope comes from the args. */
export function descriptorFor(
  capability: Capability,
  overrides: Partial<PolicyDescriptor<Args>> = {},
): PolicyDescriptor<Args> {
  const s = capabilitySpec(capability);
  const outward = s.effect === "outward" || s.effect === "irreversible";
  const modes: Mode[] =
    s.effect === "read" || capability === "message.self"
      ? ALL_MODES
      : outward
        ? ["do_it"]
        : ["do_it", "draft_for_me"];
  return {
    capability,
    effect: s.effect,
    scope: (a: Args) => a.scope,
    untrustedOutput: capability === "mail.read" || capability === "web.read",
    dataClasses: [],
    idempotency: s.effect === "read" ? "none" : "approval_or_grant_use",
    undo: capability === "email.send" ? { kind: "delay", seconds: 10 } : { kind: "none" },
    modes,
    ...overrides,
  };
}

export function args(capability: Capability, scope: Partial<ActionScope> = {}): Args {
  return { scope: { ...scopeFor(capability), ...scope } };
}

/** Owner, verified, interactive, untainted, known recipients who have messaged Rift. */
export function ctx(overrides: Partial<DecisionContext> = {}): DecisionContext {
  return {
    now: NOW,
    actor: { tier: "owner", verified: true },
    run: { kind: "interactive", chatId: "chat-1" },
    taint: { tainted: false, typedSlotsOnly: false },
    newRecipient: false,
    recipientsHaveMessagedRift: true,
    grants: [],
    ...overrides,
  };
}

export function grant(overrides: Partial<Grant> & Pick<Grant, "capability" | "kind">): Grant {
  return {
    id: `g-${overrides.kind}`,
    account: ACCOUNT,
    target: {},
    createdAt: NOW - DAY,
    expiresAt: NOW + 30 * DAY,
    uses: 0,
    createdVia: "card",
    revoked: false,
    ...overrides,
  };
}

export function entry(capability: Capability, target?: ManifestEntry["target"]): ManifestEntry {
  const s = scopeFor(capability);
  return {
    capability,
    ...(s.account === undefined ? {} : { account: s.account }),
    target: target ?? {
      ...(s.recipients === undefined ? {} : { recipients: s.recipients }),
      ...(s.site === undefined ? {} : { site: s.site }),
      ...(s.calendar === undefined ? {} : { calendar: s.calendar }),
      ...(s.group === undefined ? {} : { group: s.group }),
    },
  };
}

export function automation(
  mode: Mode,
  manifest: ManifestEntry[],
  extra: { preview?: boolean } = {},
): DecisionContext["run"] {
  return {
    kind: "automation",
    mode,
    routineId: "routine-1",
    routineVersion: 1,
    manifest,
    preview: extra.preview ?? false,
  };
}

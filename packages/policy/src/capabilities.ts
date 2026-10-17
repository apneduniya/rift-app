import { z } from "zod";

/**
 * The fixed, versioned capability vocabulary (ADR-0010 §0). Each capability maps to exactly one
 * row of the §1 default matrix. Adding a capability is a policy change: ADR amendment, a row in
 * docs/product/permissions.md and eval cases in the same PR.
 */
export const VOCABULARY_VERSION = 1;

export const CAPABILITIES = [
  "mail.read",
  "calendar.read",
  "memory.read",
  "web.read",
  "apps.read",
  "memory.write",
  "note.write",
  "list.write",
  "reminder.self",
  "draft.write",
  "message.self",
  "calendar.write_own",
  "calendar.delete_own",
  "calendar.write_family",
  "calendar.invite",
  "email.send",
  "whatsapp.send",
  "group.post",
  "vault.use",
  "booking.create",
  "browser.submit",
  "apps.write",
  "apps.send",
  "payment",
  "external.delete",
  "account.change",
  "policy.change",
] as const;

export const CapabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof CapabilitySchema>;

/** Ordered from least to most consequential. */
export const EFFECTS = ["read", "internal", "to_self", "outward", "irreversible"] as const;
export const EffectSchema = z.enum(EFFECTS);
export type Effect = z.infer<typeof EffectSchema>;

export function effectRank(effect: Effect): number {
  return EFFECTS.indexOf(effect);
}

/** True for effects that reach other people or the outside world. */
export function reachesOthers(effect: Effect): boolean {
  return effect === "outward" || effect === "irreversible";
}

/** §1 legend, plus `auto_notify_when_enabled` for the family calendar row. */
export const MATRIX_DEFAULTS = [
  "auto",
  "auto_notify",
  "auto_notify_when_enabled",
  "ask_first",
  "ask_each",
  "never",
] as const;
export type MatrixDefault = (typeof MATRIX_DEFAULTS)[number];

/** Grant kinds from the §2 expiry table and permissions.md Table 2. */
export const GRANT_KINDS = [
  "once",
  "chat",
  "task",
  "recipient",
  "household",
  "domain",
  "site",
  "routine",
  "calendar",
  "time_window",
] as const;
export const GrantKindSchema = z.enum(GRANT_KINDS);
export type GrantKind = z.infer<typeof GrantKindSchema>;

/** Which scope key a capability's grants and manifests are keyed on. */
export type ScopeTarget = "none" | "recipients" | "site" | "calendar" | "group";

export interface CapabilitySpec {
  readonly capability: Capability;
  readonly effect: Effect;
  readonly matrixDefault: MatrixDefault;
  /** Standing grant kinds the user may create. `once` (the approval itself) is not listed. */
  readonly standingGrants: readonly GrantKind[];
  readonly scopeTarget: ScopeTarget;
  /** Can be prepared as a ready-to-send draft when it cannot run (§3 Draft for me, out-of-manifest). */
  readonly draftable: boolean;
  /** §1 matrix row, in plain words. */
  readonly row: string;
}

const RECIPIENT_GRANTS = ["chat", "task", "recipient", "routine", "time_window"] as const;

function spec(
  capability: Capability,
  effect: Effect,
  matrixDefault: MatrixDefault,
  row: string,
  opts: { grants?: readonly GrantKind[]; target?: ScopeTarget; draftable?: boolean } = {},
): CapabilitySpec {
  return {
    capability,
    effect,
    matrixDefault,
    row,
    standingGrants: opts.grants ?? [],
    scopeTarget: opts.target ?? "none",
    draftable: opts.draftable ?? false,
  };
}

const READ_ROW = "Read: own mail, calendar, memory, web search, browse";
const INTERNAL_ROW = "Internal: memory, notes, lists, reminders to self, drafts, labels";

const SPECS: readonly CapabilitySpec[] = [
  spec("mail.read", "read", "auto", READ_ROW),
  spec("calendar.read", "read", "auto", READ_ROW),
  spec("memory.read", "read", "auto", READ_ROW),
  spec("web.read", "read", "auto", READ_ROW),
  spec("apps.read", "read", "auto", READ_ROW),
  spec("memory.write", "internal", "auto", INTERNAL_ROW),
  spec("note.write", "internal", "auto", INTERNAL_ROW),
  spec("list.write", "internal", "auto", INTERNAL_ROW),
  spec("reminder.self", "internal", "auto", INTERNAL_ROW),
  spec("draft.write", "internal", "auto", INTERNAL_ROW),
  spec(
    "message.self",
    "to_self",
    "auto",
    "Message the user themself (answers, briefs, nudges), through the notification gate",
  ),
  spec(
    "calendar.write_own",
    "to_self",
    "auto_notify",
    "Write to the user's own calendar, no attendees",
  ),
  spec(
    "calendar.delete_own",
    "irreversible",
    "ask_each",
    "Delete an event from the user's own calendar (there is no undo, and a hostile email could ask for it)",
  ),
  spec(
    "calendar.write_family",
    "outward",
    "auto_notify_when_enabled",
    "Agreed family event/reminder on the shared family calendar",
    { grants: ["calendar"], target: "calendar", draftable: true },
  ),
  spec(
    "calendar.invite",
    "outward",
    "ask_first",
    "Calendar change that notifies others (invite, edit/cancel with attendees, accept/decline)",
    { grants: [...RECIPIENT_GRANTS, "household"], target: "recipients", draftable: true },
  ),
  spec(
    "email.send",
    "outward",
    "ask_each",
    "Email as the user: dictated to a known recipient = auto with undo delay; composed by Rift = ask each unless granted; new recipient = ask each, no grant",
    { grants: [...RECIPIENT_GRANTS, "domain"], target: "recipients", draftable: true },
  ),
  spec(
    "whatsapp.send",
    "outward",
    "ask_first",
    "WhatsApp from the Rift number to a known person who has messaged Rift (never to anyone who has not)",
    { grants: RECIPIENT_GRANTS, target: "recipients", draftable: true },
  ),
  spec(
    "group.post",
    "outward",
    "ask_each",
    "Post into a group: asked in private, never proactive",
    { grants: ["routine"], target: "group", draftable: true },
  ),
  spec("vault.use", "outward", "ask_first", "Use a saved vault login", {
    grants: ["chat", "task", "site"],
    target: "site",
  }),
  spec("booking.create", "outward", "ask_first", "Booking with no payment (table, appointment)", {
    grants: ["chat", "task", "site"],
    target: "site",
    draftable: true,
  }),
  spec(
    "browser.submit",
    "outward",
    "ask_each",
    "Browser form submit that sends, posts or changes settings",
    { target: "site" },
  ),
  spec("apps.write", "outward", "ask_each", "Third-party app write (default for unmapped tools)"),
  spec(
    "apps.send",
    "outward",
    "ask_first",
    "Third-party app action that reaches other people as the user (Composio send/post; ADR-0019)",
    { grants: RECIPIENT_GRANTS, target: "recipients", draftable: true },
  ),
  spec("payment", "irreversible", "never", "Purchases, payments (payment links instead)"),
  spec("external.delete", "irreversible", "never", "Deletes of external data"),
  spec(
    "account.change",
    "irreversible",
    "never",
    "Account settings, auth grants, password changes; OTP/CAPTCHA (handed to the user)",
  ),
  spec(
    "policy.change",
    "irreversible",
    "never",
    "Changing Rift's own permissions or grants (only via verified chat or portal card, never a tool)",
  ),
];

const BY_CAPABILITY: ReadonlyMap<Capability, CapabilitySpec> = new Map(
  SPECS.map((s) => [s.capability, s]),
);

/** All capability specs in vocabulary order. */
export function capabilitySpecs(): readonly CapabilitySpec[] {
  return SPECS;
}

export function capabilitySpec(capability: Capability): CapabilitySpec {
  const found = BY_CAPABILITY.get(capability);
  if (found === undefined) throw new RangeError(`Unknown capability: ${capability}`);
  return found;
}

/** The capabilities that do not exist in v1 (§0: the last four are never; policy changes go through the verified card flow). */
export function isNever(capability: Capability): boolean {
  return capabilitySpec(capability).matrixDefault === "never";
}

/** Whether `kind` may be used for `capability`. `once` is allowed for every non-never class. */
export function grantKindAllowed(capability: Capability, kind: GrantKind): boolean {
  const s = capabilitySpec(capability);
  if (s.matrixDefault === "never") return false;
  if (kind === "once") return true;
  return s.standingGrants.includes(kind);
}

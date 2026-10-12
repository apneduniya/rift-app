import { z } from "zod";
import type { Capability } from "./capabilities.js";

/** People tiers (ADR-0010 §5a). `owner` is "Me". Everyone not set by the user is `unknown`. */
export const TIERS = [
  "owner",
  "household_adult",
  "relative",
  "helper",
  "friend",
  "contact",
  "unknown",
] as const;
export const TierSchema = z.enum(TIERS);
export type Tier = z.infer<typeof TierSchema>;

/** Personal data a tool reads or reveals (§0 `data_classes`), one per §5a row. */
export const DATA_CLASSES = [
  "calendar.freebusy",
  "calendar.details",
  "children.schedule",
  "location.approx",
  "location.exact",
  "preferences",
  "private",
] as const;
export const DataClassSchema = z.enum(DATA_CLASSES);
export type DataClass = z.infer<typeof DataClassSchema>;

/**
 * `limited` means the toolhost must scope results to what the person may see (their own tasks,
 * shared household events, items the user shared). The engine allows it only when the caller
 * asserts that scoping is applied.
 */
export type Access = "yes" | "limited" | "no";

const ACCESS_RANK: Record<Access, number> = { no: 0, limited: 1, yes: 2 };

export function minAccess(a: Access, b: Access): Access {
  return ACCESS_RANK[a] <= ACCESS_RANK[b] ? a : b;
}

type Row = readonly [Access, Access, Access, Access, Access, Access, Access];

/** §5a table, columns in TIERS order. "most/some/little" are `limited`. */
const DATA_ACCESS: Record<DataClass, Row> = {
  "calendar.freebusy": ["yes", "yes", "yes", "limited", "yes", "no", "no"],
  "calendar.details": ["yes", "limited", "no", "limited", "no", "no", "no"],
  "children.schedule": ["yes", "yes", "limited", "limited", "no", "no", "no"],
  "location.approx": ["yes", "yes", "yes", "no", "no", "no", "no"],
  "location.exact": ["yes", "yes", "no", "no", "no", "no", "no"],
  preferences: ["yes", "limited", "limited", "no", "limited", "no", "no"],
  /** My mail, files, memory, vault, settings. */
  private: ["yes", "no", "no", "no", "no", "no", "no"],
};

function column(tier: Tier): number {
  return TIERS.indexOf(tier);
}

export function dataAccess(tier: Tier, dataClass: DataClass): Access {
  return DATA_ACCESS[dataClass][column(tier)] ?? "no";
}

/**
 * What a non-owner may make Rift *do* (§5a "talk to Rift / leave a message", "book or commit for
 * me", "my mail, files, memory, vault, settings"). `ask_owner` = "ask me".
 */
export type ActAccess = "yes" | "ask_owner" | "relay_limited" | "no";

/** Capabilities that only the owner may cause: their mail, files, memory, vault, settings. */
const OWNER_ONLY: ReadonlySet<Capability> = new Set<Capability>([
  "mail.read",
  "memory.read",
  "apps.read",
  "memory.write",
  "note.write",
  "list.write",
  "reminder.self",
  "draft.write",
  "vault.use",
  "browser.submit",
  "apps.write",
  "apps.send",
  "payment",
  "external.delete",
  "account.change",
  "policy.change",
]);

/** "Book or commit for me": owner yes, household adult and relatives ask me, others no. */
const COMMIT: ReadonlySet<Capability> = new Set<Capability>([
  "calendar.write_own",
  "calendar.write_family",
  "calendar.invite",
  "email.send",
  "whatsapp.send",
  "group.post",
  "booking.create",
]);

export function actAccess(tier: Tier, capability: Capability): ActAccess {
  if (tier === "owner") return "yes";
  if (OWNER_ONLY.has(capability)) return "no";
  if (COMMIT.has(capability)) {
    return tier === "household_adult" || tier === "relative" ? "ask_owner" : "no";
  }
  if (capability === "message.self") return tier === "unknown" ? "relay_limited" : "yes";
  // calendar.read and web.read: governed by data classes; unknown gets nothing but one intro.
  return tier === "unknown" ? "no" : "yes";
}

const ACT_RANK: Record<ActAccess, number> = { no: 0, relay_limited: 1, ask_owner: 2, yes: 3 };

export function minActAccess(a: ActAccess, b: ActAccess): ActAccess {
  return ACT_RANK[a] <= ACT_RANK[b] ? a : b;
}

/** Unknown people: one intro, relayed, at most this many per day. */
export const UNKNOWN_RELAYS_PER_DAY = 3;

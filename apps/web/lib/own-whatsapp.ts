import "server-only";
import {
  type Database,
  type OwnWaEndReason,
  OwnWaError,
  type OwnWaMethod,
  type OwnWaStatus,
  type OwnWaWhose,
  ownWaCanRead,
  ownWaChatsMine,
  ownWaChildren,
  ownWaForget,
  ownWaLinksMine,
  ownWaRelink,
  ownWaRequestLink,
  ownWaSetPicked,
  ownWaUnlink,
  withUser,
} from "@rift/db";
import QRCode from "qrcode";

/**
 * Linked WhatsApp on the portal (ADR-0030, as amended by Adarsh on 2026-10-22). A parent links
 * any WhatsApp they have in hand as a read-only device, as many as they like, says whose phone
 * it is (theirs, a child's in the family, or someone else's, with an optional label), and picks
 * the groups Otie may read on each; default nothing linked, no groups. A child's phone is shared
 * with both parents. Every check is in the database's `own_wa_*` functions; this file only shapes
 * their results for the page and the JSON route (`/api/own-whatsapp`), which Connections uses.
 */

/** The ops kill switch (`OWN_WA_READ=0`), on by default. It is not a per-person setting. */
export const ownWhatsAppEnabled = (env: Record<string, string | undefined> = process.env) =>
  env["OWN_WA_READ"] !== "0";

export interface OwnWhatsAppChat {
  id: string;
  name: string;
  size: number | null;
  picked: boolean;
  /** ISO time Otie stopped reading it (unlinked or unpicked); what was saved is kept. */
  disconnectedAt: string | null;
  /** A stretch that may be missing after a relink, ISO times. */
  gap: { from: string; to: string | null } | null;
  savedMessages: number;
  lastMessageAt: string | null;
}

export interface OwnWhatsAppPhone {
  id: string;
  whose: OwnWaWhose;
  /** The child (`household_members.id`) for a child's phone. */
  childId: string | null;
  /** The child's name; null once the child has left the family. */
  childName: string | null;
  label: string | null;
  /** How the page names it: the label, "Your phone", "Aarav's phone" or "Someone else's phone". */
  title: string;
  /** The current person linked it (only they relink it and see its QR or code). */
  mine: boolean;
  linkedBy: string;
  status: OwnWaStatus;
  method: OwnWaMethod;
  /** The QR to scan (SVG), only to the linker and only while fresh. */
  qrSvg: string | null;
  /** The 8-character code to type on the phone, only to the linker and only while fresh. */
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  linkedAt: string | null;
  endedAt: string | null;
  endReason: OwnWaEndReason | null;
  chats: OwnWhatsAppChat[];
}

export interface OwnWhatsAppView {
  /** Linking is on for this deployment (kill switch). */
  enabled: boolean;
  /** Only parents (admin, co-admin) link, pick and read (ADR-0030 §1). */
  canLink: boolean;
  /** The family's children and child profiles, for "whose phone" (parents only). */
  children: Array<{ id: string; name: string }>;
  /** Every linked phone this person may see: theirs, then the family's child phones. */
  phones: OwnWhatsAppPhone[];
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** A phone's name on the page. */
export function phoneTitle(p: {
  whose: OwnWaWhose;
  label: string | null;
  childName: string | null;
  mine: boolean;
  linkedBy: string;
}): string {
  if (p.label) return p.label;
  if (p.whose === "child") return p.childName ? `${p.childName}'s phone` : "A child's phone";
  if (p.whose === "mine") return p.mine ? "Your phone" : `${p.linkedBy}'s phone`;
  return "Someone else's phone";
}

export async function loadOwnWhatsApp(db: Database, userId: string): Promise<OwnWhatsAppView> {
  const { links, chats, children, parent } = await withUser(db, userId, async (tx) => {
    const isParent = await ownWaCanRead(tx);
    return {
      parent: isParent,
      links: await ownWaLinksMine(tx),
      chats: await ownWaChatsMine(tx),
      children: isParent ? await ownWaChildren(tx) : [],
    };
  });
  const phones = await Promise.all(
    links.map(async (l): Promise<OwnWhatsAppPhone> => ({
      id: l.id,
      whose: l.whose,
      childId: l.childMemberId,
      childName: l.childName,
      label: l.label,
      title: phoneTitle(l),
      mine: l.mine,
      linkedBy: l.linkedBy,
      status: l.status,
      method: l.method,
      qrSvg: l.pairingQr ? await QRCode.toString(l.pairingQr, { type: "svg", margin: 1 }) : null,
      pairingCode: l.pairingCode,
      pairingExpiresAt: iso(l.pairingExpiresAt),
      linkedAt: iso(l.linkedAt),
      endedAt: iso(l.endedAt),
      endReason: l.endReason,
      chats: chats
        .filter((c) => c.linkId === l.id)
        .map((c) => ({
          id: c.id,
          name: c.name,
          size: c.size,
          picked: c.picked,
          disconnectedAt: iso(c.disconnectedAt),
          gap: c.gapFrom ? { from: c.gapFrom.toISOString(), to: iso(c.gapTo) } : null,
          savedMessages: c.messageCount,
          lastMessageAt: iso(c.lastMessageAt),
        })),
    })),
  );
  return {
    enabled: ownWhatsAppEnabled(),
    canLink: parent,
    children: children.map((c) => ({ id: c.memberId, name: c.name })),
    phones,
  };
}

const live = (p: OwnWhatsAppPhone) => p.status === "linked" || p.status === "pairing";

/**
 * Whether Connections shows linked WhatsApp, and how:
 * - parents: always, while the kill switch is on; while it is off, only if something is still
 *   linked or saved (unlink and delete keep working, §11);
 * - anyone else (a former parent, now a child somewhere): a delete-only view while they still
 *   have links or saved messages, so they can always erase them. Children who never linked see
 *   nothing.
 */
export function ownWhatsAppShown(view: OwnWhatsAppView | null): OwnWhatsAppView | null {
  if (!view) return null;
  const kept = view.phones.some((p) => live(p) || p.chats.some((c) => c.savedMessages > 0));
  if (!view.canLink) return view.phones.length > 0 ? view : null;
  if (view.enabled) return view;
  return kept ? view : null;
}

/** What the person asked for, as the JSON route takes it. */
export type OwnWhatsAppAction =
  | {
      action: "link";
      method: OwnWaMethod;
      whose: OwnWaWhose;
      childId: string | null;
      label: string | null;
      number: string | null;
    }
  | { action: "relink"; linkId: string; method: OwnWaMethod; number: string | null }
  | { action: "pick"; linkId: string; chatIds: string[] }
  | { action: "unlink"; linkId: string }
  | { action: "delete"; linkId: string; chatId: string | null };

export type OwnWhatsAppOutcome =
  { ok: true; linkId?: string; picked?: number; deleted?: number } | { ok: false; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const method = (v: unknown): OwnWaMethod | null => (v === "qr" || v === "code" ? v : null);
/** Optional short text (label, number as typed): a string of at most `max`, or null. */
const optional = (v: unknown, max: number): string | null | undefined =>
  v === undefined || v === null ? null : typeof v === "string" && v.length <= max ? v : undefined;

/**
 * The number typed for a pairing code, as E.164 ("+65 8123 4567" → "+6581234567"; "00" works
 * for "+"). Null when it isn't one: the country code is needed. Never logged.
 */
export function pairingNumber(typed: string | null): string | null {
  if (!typed) return null;
  const compact = typed.replace(/[\s().-]/g, "").replace(/^00/, "+");
  return /^\+[1-9]\d{6,14}$/.test(compact) ? compact : null;
}

/** Parses the route's JSON body; null when it is not one of the actions, well formed. */
export function parseAction(body: unknown): OwnWhatsAppAction | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  switch (b["action"]) {
    case "link": {
      const m = method(b["method"]);
      const whose = b["whose"];
      const childId = b["childId"] ?? null;
      const label = optional(b["label"], 80);
      const number = optional(b["number"], 40);
      if (!m || (whose !== "mine" && whose !== "child" && whose !== "other")) return null;
      if (childId !== null && !isId(childId)) return null;
      if (label === undefined || number === undefined) return null;
      return { action: "link", method: m, whose, childId, label, number };
    }
    case "relink": {
      const m = method(b["method"]);
      const number = optional(b["number"], 40);
      return m && isId(b["linkId"]) && number !== undefined
        ? { action: "relink", linkId: b["linkId"], method: m, number }
        : null;
    }
    case "pick": {
      const ids = b["chatIds"];
      return isId(b["linkId"]) && Array.isArray(ids) && ids.length <= 200 && ids.every(isId)
        ? { action: "pick", linkId: b["linkId"], chatIds: ids }
        : null;
    }
    case "unlink":
      return isId(b["linkId"]) ? { action: "unlink", linkId: b["linkId"] } : null;
    case "delete": {
      const id = b["chatId"];
      return isId(b["linkId"]) && (id === null || isId(id))
        ? { action: "delete", linkId: b["linkId"], chatId: id }
        : null;
    }
    default:
      return null;
  }
}

/**
 * Runs one action as the signed-in person. Linking, relinking and picking need the kill switch
 * on; unlink and delete always work, so people can stop and erase even while it is off. A pairing
 * code needs a well-formed number (`bad_number`).
 */
export async function runOwnWhatsApp(
  db: Database,
  userId: string,
  a: OwnWhatsAppAction,
): Promise<OwnWhatsAppOutcome> {
  if (
    (a.action === "link" || a.action === "relink" || a.action === "pick") &&
    !ownWhatsAppEnabled()
  )
    return { ok: false, reason: "paused" };
  let number: string | null = null;
  if ((a.action === "link" || a.action === "relink") && a.method === "code") {
    number = pairingNumber(a.number);
    if (!number) return { ok: false, reason: "bad_number" };
  }
  try {
    return await withUser(db, userId, async (tx) => {
      switch (a.action) {
        case "link":
          return {
            ok: true,
            linkId: await ownWaRequestLink(tx, {
              method: a.method,
              whose: a.whose,
              childMemberId: a.whose === "child" ? a.childId : null,
              label: a.label,
              number,
            }),
          };
        case "relink":
          return { ok: true, linkId: await ownWaRelink(tx, a.linkId, a.method, number) };
        case "pick":
          return { ok: true, picked: await ownWaSetPicked(tx, a.linkId, a.chatIds) };
        case "unlink":
          await ownWaUnlink(tx, a.linkId);
          return { ok: true };
        case "delete":
          return { ok: true, deleted: await ownWaForget(tx, a.linkId, a.chatId) };
      }
    });
  } catch (error: unknown) {
    if (error instanceof OwnWaError) return { ok: false, reason: error.reason };
    throw error;
  }
}

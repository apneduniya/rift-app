import "server-only";
import {
  type Database,
  type OwnWaEndReason,
  OwnWaError,
  type OwnWaMethod,
  type OwnWaStatus,
  ownWaChatsMine,
  ownWaForget,
  ownWaRequestLink,
  ownWaSetPicked,
  ownWaState,
  ownWaUnlink,
  schema,
  withUser,
} from "@rift/db";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";

/**
 * "Your own WhatsApp" on the portal (ADR-0030). A parent links their own WhatsApp as a read-only
 * device and picks the groups Otie may read; default not linked, no groups. Every check is in
 * the database's `own_wa_*` functions; this file only shapes their results for the page and the
 * JSON route (`/api/own-whatsapp`), which the Connections page uses.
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

export interface OwnWhatsAppView {
  /** Linking is on for this deployment (kill switch). */
  enabled: boolean;
  /** Only parents (admin, co-admin) may link (ADR-0030 §1). */
  canLink: boolean;
  status: OwnWaStatus | "none";
  method: OwnWaMethod | null;
  /** The QR to scan (SVG), only while fresh. */
  qrSvg: string | null;
  /** The 8-character code to type on the phone, only while fresh. */
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  linkedAt: string | null;
  endedAt: string | null;
  endReason: OwnWaEndReason | null;
  chats: OwnWhatsAppChat[];
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export async function loadOwnWhatsApp(db: Database, userId: string): Promise<OwnWhatsAppView> {
  const { state, chats, role } = await withUser(db, userId, async (tx) => {
    const M = schema.householdMembers;
    const [me] = await tx.select({ role: M.role }).from(M).where(eq(M.userId, userId));
    return { state: await ownWaState(tx), chats: await ownWaChatsMine(tx), role: me?.role };
  });
  const qrSvg = state?.pairingQr
    ? await QRCode.toString(state.pairingQr, { type: "svg", margin: 1 })
    : null;
  return {
    enabled: ownWhatsAppEnabled(),
    canLink: role === "admin" || role === "co_admin",
    status: state?.status ?? "none",
    method: state?.method ?? null,
    qrSvg,
    pairingCode: state?.pairingCode ?? null,
    pairingExpiresAt: iso(state?.pairingExpiresAt ?? null),
    linkedAt: iso(state?.linkedAt ?? null),
    endedAt: iso(state?.endedAt ?? null),
    endReason: state?.endReason ?? null,
    chats: chats.map((c) => ({
      id: c.id,
      name: c.name,
      size: c.size,
      picked: c.picked,
      disconnectedAt: iso(c.disconnectedAt),
      gap: c.gapFrom ? { from: c.gapFrom.toISOString(), to: iso(c.gapTo) } : null,
      savedMessages: c.messageCount,
      lastMessageAt: iso(c.lastMessageAt),
    })),
  };
}

/**
 * Whether Connections shows "Your own WhatsApp": parents only (§1). While the ops kill switch is
 * off it is hidden, unless the person still has a link or saved messages: unlink and delete keep
 * working then, so they can always stop and erase (§11).
 */
export function ownWhatsAppShown(view: OwnWhatsAppView | null): OwnWhatsAppView | null {
  if (!view?.canLink) return null;
  if (view.enabled) return view;
  const live = view.status === "linked" || view.status === "pairing";
  return live || view.chats.some((c) => c.savedMessages > 0) ? view : null;
}

/** What the person asked for, as the JSON route takes it. */
export type OwnWhatsAppAction =
  | { action: "link"; method: OwnWaMethod }
  | { action: "pick"; chatIds: string[] }
  | { action: "unlink" }
  | { action: "delete"; chatId: string | null };

export type OwnWhatsAppOutcome =
  { ok: true; picked?: number; deleted?: number } | { ok: false; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses the route's JSON body; null when it is not one of the four actions. */
export function parseAction(body: unknown): OwnWhatsAppAction | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  switch (b["action"]) {
    case "link":
      return b["method"] === "qr" || b["method"] === "code"
        ? { action: "link", method: b["method"] }
        : null;
    case "pick": {
      const ids = b["chatIds"];
      return Array.isArray(ids) &&
        ids.length <= 200 &&
        ids.every((i) => typeof i === "string" && UUID.test(i))
        ? { action: "pick", chatIds: ids as string[] }
        : null;
    }
    case "unlink":
      return { action: "unlink" };
    case "delete": {
      const id = b["chatId"];
      return id === null || (typeof id === "string" && UUID.test(id))
        ? { action: "delete", chatId: id }
        : null;
    }
    default:
      return null;
  }
}

/**
 * Runs one action as the signed-in person. Linking and picking need the kill switch on; unlink
 * and delete always work, so people can stop and erase even while it is off.
 */
export async function runOwnWhatsApp(
  db: Database,
  userId: string,
  a: OwnWhatsAppAction,
): Promise<OwnWhatsAppOutcome> {
  if ((a.action === "link" || a.action === "pick") && !ownWhatsAppEnabled())
    return { ok: false, reason: "paused" };
  try {
    return await withUser(db, userId, async (tx) => {
      switch (a.action) {
        case "link":
          await ownWaRequestLink(tx, a.method);
          return { ok: true };
        case "pick":
          return { ok: true, picked: await ownWaSetPicked(tx, a.chatIds) };
        case "unlink":
          await ownWaUnlink(tx);
          return { ok: true };
        case "delete":
          return { ok: true, deleted: await ownWaForget(tx, a.chatId) };
      }
    });
  } catch (error: unknown) {
    if (error instanceof OwnWaError) return { ok: false, reason: error.reason };
    throw error;
  }
}

import { type ConnectLinkClaims, uuidv7, verifyConnectLink } from "@rift/core";
import { appAccounts, type Database, noteAppConnected, schema, withUser } from "@rift/db";
import { and, eq, isNotNull } from "drizzle-orm";
import { connectableApp } from "./apps";
import { config } from "./config";
import { settleNewConnection } from "./connections";
import { connector } from "./connector";
import { recordAppConnection } from "./onboarding";
import { enqueueTurn } from "./turns";

/**
 * Connecting an app from a link Rift sent in chat (ADR-0019): the signed link stands in for a
 * portal session. It names the user, the app and the chat; nothing in the query string is trusted.
 * Opening it starts nothing: a confirm page says whose Otie it is, and only its Continue (a POST)
 * starts the sign-in, never for someone signed in to the portal as another person (OT-011).
 */
export type ChatConnect =
  | { ok: true; claims: ConnectLinkClaims; app: NonNullable<ReturnType<typeof connectableApp>> }
  | { ok: false; reason: "expired" | "unavailable" };

/** Composio can take a while; the return leg accepts the link for this long after it expires. */
const RETURN_GRACE_MS = 30 * 60_000;

export function readConnectLink(token: string, returning = false): ChatConnect {
  const key = config().connectLinkKey;
  if (!key) return { ok: false, reason: "unavailable" };
  const claims = verifyConnectLink(token, key, Date.now(), returning ? RETURN_GRACE_MS : 0);
  if (!claims) return { ok: false, reason: "expired" };
  const app = connectableApp(claims.app, { fromChat: true });
  return app ? { ok: true, claims, app } : { ok: false, reason: "unavailable" };
}

/**
 * Someone signed in to the portal as a different person than the link names (OT-011). Signed out
 * is fine: the link is usually tapped in WhatsApp's in-app browser, without a portal session.
 */
export function someoneElse(claims: ConnectLinkClaims, viewerId: string | null): boolean {
  return viewerId !== null && viewerId !== claims.userId;
}

/**
 * What the confirm page may say about whose Otie a link connects to: the first name and the last
 * two digits of their verified WhatsApp number, nothing more.
 */
export async function linkOwner(
  db: Database,
  userId: string,
): Promise<{ firstName: string | null; lastDigits: string | null }> {
  return withUser(db, userId, async (tx) => {
    const [u] = await tx
      .select({ name: schema.users.displayName })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    const [w] = await tx
      .select({ number: schema.channelIdentities.externalId })
      .from(schema.channelIdentities)
      .where(
        and(
          eq(schema.channelIdentities.userId, userId),
          eq(schema.channelIdentities.channel, "whatsapp"),
          isNotNull(schema.channelIdentities.verifiedAt),
        ),
      )
      .limit(1);
    const firstName = u?.name?.trim().split(/\s+/)[0]?.slice(0, 40) || null;
    const digits = (w?.number.split("@")[0] ?? "").replace(/\D/g, "");
    return { firstName, lastDigits: digits.length >= 4 ? digits.slice(-2) : null };
  });
}

/**
 * Continue on the confirm page: Composio's hosted sign-in for the link's user and app, or the
 * result page when it is already connected. Returns where to send the browser.
 */
export async function startChatConnect(
  db: Database,
  link: Extract<ChatConnect, { ok: true }>,
  token: string,
): Promise<string> {
  const { claims, app } = link;
  const c = config();
  const result = (q: string) => `${c.publicUrl}/connected?${q}`;
  try {
    // Asked for another account: always go to sign-in, never reuse the one already connected.
    const existing = claims.another ? null : await activeAccount(db, claims.userId, app.toolkit);
    if (existing) {
      await finishChatConnect(db, claims, app, existing);
      return result(`state=ok&app=${app.id}`);
    }
    const started = await connector().start(
      claims.userId,
      app.toolkit,
      `${c.publicUrl}/c/${token}/done`,
      { another: claims.another === true },
    );
    if (started.kind === "connected") {
      await finishChatConnect(db, claims, app, started.externalAccountId);
      return result(`state=ok&app=${app.id}`);
    }
    return started.url;
  } catch {
    return result(`state=unavailable&app=${app.id}`);
  }
}

/**
 * The user's live Composio account for this toolkit: one Rift hasn't recorded yet if there is
 * one (a just-added second account or a reconnect), else the newest. `tries` > 1 waits a second
 * between looks: a connection can finish a moment after Composio redirects back. With
 * `onlyNew`, an account Rift already has doesn't count.
 */
export async function activeAccount(
  db: Database,
  userId: string,
  toolkit: string,
  tries = 1,
  opts: { onlyNew?: boolean } = {},
): Promise<string | null> {
  const known = new Set(
    (await withUser(db, userId, (tx) => appAccounts(tx, [toolkit]))).map(
      (r) => r.externalAccountId,
    ),
  );
  for (let i = 0; i < tries; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1000));
    const live = [...(await connector().statuses(userId))]
      .filter(([, s]) => s.toolkit === toolkit && s.status === "ok")
      .toSorted(([, a], [, b]) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    const fresh = live.find(([id]) => !known.has(id));
    if (fresh) return fresh[0];
    if (!opts.onlyNew && live[0]) return live[0][0];
  }
  return null;
}

/**
 * A connection this link just made that Google gave without the scope it exists for (the box
 * unticked on the consent screen): the newest one Rift doesn't have yet, or null.
 */
export async function newMissingScopeAccount(
  db: Database,
  userId: string,
  toolkit: string,
): Promise<string | null> {
  const known = new Set(
    (await withUser(db, userId, (tx) => appAccounts(tx, [toolkit]))).map(
      (r) => r.externalAccountId,
    ),
  );
  const found = [...(await connector().statuses(userId))]
    .filter(([id, s]) => s.toolkit === toolkit && s.missingScope && !known.has(id))
    .toSorted(([, a], [, b]) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return found[0]?.[0] ?? null;
}

/**
 * Records the connection, says so in the chat the link came from, and starts a turn so Rift
 * finishes what the person asked ("what's on my calendar?") without them asking again.
 */
export async function finishChatConnect(
  db: Database,
  claims: ConnectLinkClaims,
  app: { name: string; toolkit: string },
  externalAccountId: string,
): Promise<void> {
  await recordAppConnection(db, claims.userId, {
    toolkit: app.toolkit,
    externalAccountId,
    status: "ok",
  });
  // Its address becomes the account's label; a reconnect retires the connection it replaces.
  const address = await settleNewConnection(
    db,
    connector(),
    claims.userId,
    app.toolkit,
    externalAccountId,
  ).catch(() => null);
  await withUser(db, claims.userId, (tx) =>
    tx
      .insert(schema.outboxMessages)
      .values({
        id: uuidv7(),
        userId: claims.userId,
        conversationId: claims.conversationId,
        idempotencyKey: `connect:${externalAccountId}`,
        payload: { text: `✅ ${app.name} is connected${address ? ` (${address})` : ""}.` },
      })
      .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey }),
  );
  const noted = await withUser(db, claims.userId, (tx) =>
    noteAppConnected(tx, claims.conversationId, app.name, externalAccountId),
  );
  // Best effort: the note waits for the next turn if the queue can't be reached right now.
  if (noted) await enqueueTurn(claims.conversationId, claims.userId).catch(() => undefined);
}

/** Reconnecting an AI plan can take up to 10 minutes of sign-in after the link was opened. */
const PLAN_GRACE_MS = 15 * 60_000;

/** A "reconnect your AI plan" link from chat (app "plan"), or null. */
export function readPlanLink(token: string): ConnectLinkClaims | null {
  const key = config().connectLinkKey;
  if (!key) return null;
  const claims = verifyConnectLink(token, key, Date.now(), PLAN_GRACE_MS);
  return claims?.app === "plan" ? claims : null;
}

/** Says so in the chat and lets Rift answer whatever arrived while it was signed out. */
export async function finishPlanReconnect(
  db: Database,
  claims: ConnectLinkClaims,
  name: string,
): Promise<void> {
  const key = `plan:${claims.conversationId}:${claims.exp}`;
  await withUser(db, claims.userId, (tx) =>
    tx
      .insert(schema.outboxMessages)
      .values({
        id: uuidv7(),
        userId: claims.userId,
        conversationId: claims.conversationId,
        idempotencyKey: key,
        payload: { text: `✅ ${name} is reconnected. I'm back.` },
      })
      .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey }),
  );
  const noted = await withUser(db, claims.userId, (tx) =>
    noteAppConnected(tx, claims.conversationId, name, key),
  );
  if (noted) await enqueueTurn(claims.conversationId, claims.userId).catch(() => undefined);
}

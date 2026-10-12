import { type ConnectLinkClaims, uuidv7, verifyConnectLink } from "@rift/core";
import { type Database, noteAppConnected, schema, withUser } from "@rift/db";
import { connectableApp } from "./apps";
import { config } from "./config";
import { connector } from "./connector";
import { recordAppConnection } from "./onboarding";
import { enqueueTurn } from "./turns";

/**
 * Connecting an app from a link Rift sent in chat (ADR-0019): the signed link stands in for a
 * portal session. It names the user, the app and the chat; nothing in the query string is trusted.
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
  const app = connectableApp(claims.app);
  return app ? { ok: true, claims, app } : { ok: false, reason: "unavailable" };
}

/**
 * The user's live Composio account for this toolkit. `tries` > 1 waits a second between looks:
 * a connection can finish a moment after Composio redirects back.
 */
export async function activeAccount(
  userId: string,
  toolkit: string,
  tries = 1,
): Promise<string | null> {
  for (let i = 0; i < tries; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1000));
    const statuses = await connector().statuses(userId);
    const live = [...statuses].find(([, s]) => s.toolkit === toolkit && s.status === "ok");
    if (live) return live[0];
  }
  return null;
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
  await withUser(db, claims.userId, (tx) =>
    tx
      .insert(schema.outboxMessages)
      .values({
        id: uuidv7(),
        userId: claims.userId,
        conversationId: claims.conversationId,
        idempotencyKey: `connect:${externalAccountId}`,
        payload: { text: `✅ ${app.name} is connected.` },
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

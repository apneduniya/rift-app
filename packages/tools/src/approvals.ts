import { uuidv7 } from "@rift/core";
import { finishApproval, schema, settleApproval, type Tx, withUser } from "@rift/db";
import {
  type Capability,
  coveredByApproval,
  decide,
  type Grant,
  type GrantKind,
  type PolicyDescriptor,
} from "@rift/policy";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { describeAction, evidenceOf } from "./actions.js";
import { fail, ok, type ToolContext, type ToolResult, type TriggerMessage } from "./context.js";
import { actionHash, decisionContext } from "./policy-context.js";
import {
  callTool,
  descriptorFor,
  keepUntrusted,
  notAllowed,
  prepareCall,
  type RiftTool,
  runTool,
} from "./registry.js";
import { insertSiteGrant } from "./standing-grants.js";

/**
 * Approval cards (ADR-0010 §4 "consent is decided by code"). An action the policy says needs the
 * user's OK becomes a card in their private chat: what will happen, rendered by code, with Yes /
 * No. A later explicit "yes" from the verified user, answering the newest open card in that chat
 * before it expires, runs exactly that action once; the execution is recorded with the approval
 * id as its idempotency key, so a retry can never act twice.
 */
export const APPROVAL_TTL_MS = 24 * 3_600_000;

const YES = new Set([
  "1",
  "yes",
  "y",
  "yes please",
  "yes go ahead",
  "yes send it",
  "yes do it",
  "yes book it",
  "go ahead",
  "send it",
  "do it",
  "approve",
  "approved",
  "confirm",
  "confirmed",
]);

/** An explicit yes in words (or "1", the card's Yes). "ok", "sure" and 👍 are not enough. */
export function isExplicitYes(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[.!,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return YES.has(t);
}

const ownWords = (t: TriggerMessage) => t.fromUser && !t.reaction && !t.revisionOf;

interface CardRequest {
  tool: string;
  capability: Capability;
  hash: string;
  /** The model's validated input, prepared again when the user answers. */
  input: unknown;
  card: string;
  /** Standing grants the card offers (only `site` so far: "Always for this site"). */
  offer?: readonly GrantKind[];
  /**
   * The card quotes outside content whatever the turn's taint: the tool's output is untrusted
   * (`browser_submit`'s card is the page's own labels), so it is replayed fenced (OT-062).
   */
  quotesOutside?: boolean;
}

/** An "always" answer: only for a card that offered a standing grant. */
const ALWAYS = new Set(["3", "always", "yes always", "always ok", "always for this site"]);

export function isExplicitAlways(text: string): boolean {
  return ALWAYS.has(
    text
      .toLowerCase()
      .replace(/[.!,]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

interface Preview {
  card: string;
  input: unknown;
  conversationId: string;
  /** The turn that made the card had untrusted content (cards from before 2026-10-18: unknown). */
  tainted?: boolean;
  /** Standing grants the card offered ("Always for this site"). */
  offer?: GrantKind[];
  /** The card's text quotes outside content (`CardRequest.quotesOutside`). */
  outside?: true;
}

const conversationOf = (conversationId: string) =>
  sql`${schema.approvalRequests.preview}->>'conversationId' = ${conversationId}`;

/** Creates (or finds the identical open) card and queues it in the user's private chat. */
export async function requestApproval(ctx: ToolContext, req: CardRequest): Promise<ToolResult> {
  if (ctx.claims.scope.kind !== "private" || ctx.claims.run.kind !== "interactive") {
    return fail(
      "This needs the user's OK, which can only be given in their private chat with Otie. Tell them what you'd do and ask them to message Otie directly.",
    );
  }
  const { userId, conversationId, turnId } = ctx.claims;
  const id = await withUser(ctx.db, userId, async (tx) => {
    const offer = [...(req.offer ?? [])].toSorted();
    const candidates = await tx
      .select({
        id: schema.approvalRequests.id,
        offer: schema.approvalRequests.offer,
        turnId: schema.approvalRequests.turnId,
      })
      .from(schema.approvalRequests)
      .where(
        and(
          eq(schema.approvalRequests.state, "pending"),
          eq(schema.approvalRequests.actionHash, req.hash),
          gt(schema.approvalRequests.expiresAt, ctx.now),
          conversationOf(conversationId),
        ),
      );
    // The same card only if it offers the same choices: one raised in a tainted session has no
    // "Always", and a clean session asking again gets a card that does (live run 2).
    const open = candidates.find(
      (c) =>
        JSON.stringify(Array.isArray(c.offer) ? [...(c.offer as string[])].toSorted() : []) ===
        JSON.stringify(offer),
    );
    if (open) {
      // Asked again in a later turn: show the same card again, so the person sees what is
      // waiting and a yes is about it (live run 2: not showing it left the turn with no reply).
      // Within one turn, never twice.
      if (open.turnId !== turnId || !(await cardIsLatest(tx, conversationId, open.id, turnId)))
        await queueCard(
          tx,
          ctx,
          `approval:${open.id}:${turnId}`,
          req.card,
          req.offer,
          ctx.claims.tainted || req.quotesOutside === true,
        );
      return open.id;
    }
    const created = uuidv7();
    const preview: Preview = {
      card: req.card,
      input: req.input,
      conversationId,
      tainted: ctx.claims.tainted,
      ...(req.offer?.length ? { offer: [...req.offer] } : {}),
      ...(req.quotesOutside ? { outside: true as const } : {}),
    };
    await tx.insert(schema.approvalRequests).values({
      id: created,
      userId,
      capability: req.capability,
      tool: req.tool,
      actionHash: req.hash,
      preview,
      offer: [...(req.offer ?? [])],
      turnId,
      expiresAt: new Date(ctx.now.getTime() + APPROVAL_TTL_MS),
    });
    await queueCard(
      tx,
      ctx,
      `approval:${created}`,
      req.card,
      req.offer,
      ctx.claims.tainted || req.quotesOutside === true,
    );
    return created;
  });
  return ok({
    needs_approval: true,
    approval_id: id,
    card_sent: true,
    next: "The user now has a card with exactly what will happen and Yes/No. Don't repeat it or do it another way. When they answer in a later message, call approval_answer with this approval_id.",
  });
}

/**
 * The cards this turn queued in this chat (new ones and ones shown again), as sent. Same keys and
 * status filter the worker uses to count the turn's reply (`turnReplied`): a card the gateway
 * already failed or blocked never reached the person, so it doesn't count. A card still queued
 * here can still fail on its own (the gateway marks one row failed and sends the next, so a card
 * whose choices fail while plain text would go). Then a held "reply yes" follow-up leaves the
 * person nothing. Accepted: it is a double failure, `turnReplied` already counts a queued card the
 * same way, and the card is what they answer.
 */
export async function cardsThisTurn(
  tx: Tx,
  conversationId: string,
  turnId: string,
): Promise<string[]> {
  const o = schema.outboxMessages;
  const rows = await tx
    .select({ payload: o.payload })
    .from(o)
    .where(
      and(
        eq(o.conversationId, conversationId),
        sql`${o.status} not in ('failed', 'blocked')`,
        sql`(${o.idempotencyKey} like ${`approval:%:${turnId}`}
          or ${o.idempotencyKey} in (
            select 'approval:' || a.id from ${schema.approvalRequests} a where a.turn_id = ${turnId}))`,
      ),
    );
  return rows.map((r) => (r.payload as { text?: string }).text ?? "").filter(Boolean);
}

/**
 * Words that only point at the card or say how to answer it ("I've sent you a card… just reply
 * yes to confirm"). Never a negation, a time, a name, a correction or a state ("no", "not",
 * "can't", "actually", "also", "has", "is", "done", "sent"): those are news, and keep the message.
 */
const ABOUT_THE_CARD = new Set(
  (
    "i ve ll m here s it its this the a an you your card approval above below " +
    "check see just please reply answer tap type say with yes or and to confirm approve go ahead " +
    "shall will for so of on in at once when"
  ).split(" "),
);

/**
 * A message is only a repeat if it points at the card or says how to answer it. Without one of
 * these, a message made of card words is still news ("I've sent it." after an earlier action).
 */
const POINTS_AT_CARD = new Set(
  "card approval above below reply answer tap approve confirm".split(" "),
);

/**
 * A negation is always news, even when the card says it too: the vault card says Otie "won't
 * submit" anything, and "I won't submit it. Reply yes on the card." is a cancellation, not a repeat.
 */
const NEGATION = /\b(no|not|never|none|nothing|nobody|cannot|instead|stop)\b|n['’]t\b/iu;

/**
 * How to answer a card ("Reply yes or no", "Tap Yes/No", "yes, no or always"): the card's own
 * ask, so its "no" is not a negation. Only with "or" or "/" between, or "or always" after: "Yes,
 * no problem" is not an answer phrase, and its "no" stays news.
 */
const ANSWERS =
  /\byes\b[\s*_]*(?:(?:\/|\bor\b)[\s*_]*no\b|,[\s*_]*no\b[\s*_]*,?[\s*_]*or[\s*_]+always\b)/giu;

/**
 * Words that report what happened: always news, even when the card has them too (a drafted email
 * can say "I've sent the report"). Except "sent you" or "send you" a card, and "to send" or "I'll
 * send" in how to answer it ("Reply yes to send it").
 */
const STATE = new Set("sent send sending done has have had is was were did".split(" "));
const cardTalk = (w: string, i: number, mine: readonly string[]) =>
  (w === "sent" || w === "send" || w === "sending") &&
  (mine[i + 1] === "you" || (w === "send" && ["to", "ll", "will"].includes(mine[i - 1] ?? "")));

/** Where a card's fixed ask starts, after what it will do. */
const CARD_ASK = "\n\nShall I go ahead?";

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * A message that only says the card again ("I've sent you a card to add this for Arjun. Reply yes
 * to confirm"): it points at the card, and every word of it is the card's own or only about the
 * card. One word of news ("Also, swim moved to 5pm", "Arjun can't…", "Your card ending 4421…",
 * "I've sent it") keeps the whole message.
 */
export function repeatsCard(message: string, card: string): boolean {
  const text = message.replace(ANSWERS, "yes");
  const mine = words(text);
  if (mine.length < 3 || !mine.some((w) => POINTS_AT_CARD.has(w)) || NEGATION.test(text))
    return false;
  // Only what the card says will happen, from its heading: not its fixed ask ("Reply *yes* or
  // *no*" would make "no" one of every card's words), nor a body it quotes after a blank line (an
  // email's or a Teams post's own words are no proof the message is about the card).
  const heading = (card.split(CARD_ASK)[0] ?? "").split("\n\n")[0] ?? "";
  const theirs = new Set(words(heading));
  return mine.every((w, i) =>
    STATE.has(w) ? cardTalk(w, i, mine) : theirs.has(w) || ABOUT_THE_CARD.has(w),
  );
}

/**
 * Queues the card in the person's chat. A card raised in a tainted turn may quote a page or mail
 * (a typing card's text, a link, a submit card's details), so its message is marked
 * `approval card`: later turns replay it fenced as outside content, not as Otie's own words
 * (OT-062). `tainted` is the turn that wrote the card's text (unknown: treated as tainted).
 */
async function queueCard(
  tx: Tx,
  ctx: ToolContext,
  key: string,
  card: string,
  offer: readonly GrantKind[] = [],
  tainted: boolean | undefined = ctx.claims.tainted,
): Promise<void> {
  // "Always" keeps choices 1 and 2 meaning what they mean on every other card.
  const always = offer.includes("site");
  await tx
    .insert(schema.outboxMessages)
    .values({
      id: uuidv7(),
      userId: ctx.claims.userId,
      conversationId: ctx.claims.conversationId,
      idempotencyKey: key,
      payload: {
        text: always
          ? `${card}${CARD_ASK} Reply *yes*, *no*, or *always* to allow this for this site from now on.`
          : `${card}${CARD_ASK} Reply *yes* or *no*.`,
        choices: [
          { id: "1", label: "Yes" },
          { id: "2", label: "No" },
          ...(always ? [{ id: "3", label: "Always for this site" }] : []),
        ],
        ...(tainted === false ? {} : { untrusted: "approval card" }),
      },
    })
    .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
}

/**
 * Whether the card (its latest showing) is the last thing Rift asked in this chat before this
 * turn, so a bare "yes" or "1" can only be about it, not a later question. Not counted:
 * reactions, this turn's own messages, and plain words sent in the same turn as the card (like
 * "I've sent you the details") — but a numbered question in that turn does count.
 */
async function cardIsLatest(
  tx: Tx,
  conversationId: string,
  approvalId: string,
  turnId: string,
): Promise<boolean> {
  const o = schema.outboxMessages;
  const card = `approval:${approvalId}`;
  const [shown] = await tx
    .select({ key: o.idempotencyKey, at: o.createdAt })
    .from(o)
    .where(
      and(
        eq(o.conversationId, conversationId),
        sql`(${o.idempotencyKey} = ${card} or ${o.idempotencyKey} like ${`${card}:%`})`,
      ),
    )
    .orderBy(desc(o.createdAt))
    .limit(1);
  if (!shown) return false;
  const [request] = await tx
    .select({ turnId: schema.approvalRequests.turnId })
    .from(schema.approvalRequests)
    .where(eq(schema.approvalRequests.id, approvalId));
  const shownIn = shown.key === card ? request?.turnId : shown.key.slice(card.length + 1);
  const r = await tx.execute(sql`
    select exists (
      select 1 from ${o}
      where ${o.conversationId} = ${conversationId}
        and ${o.createdAt} > ${shown.at}
        and ${o.idempotencyKey} <> ${card}
        and ${o.idempotencyKey} not like ${`${card}:%`}
        and ${o.idempotencyKey} not like ${`${turnId}:%`}
        and ${o.payload}->'reaction' is null
        and not (${o.idempotencyKey} like ${`${shownIn ?? "-"}:%`} and ${o.payload}->'choices' is null)
    ) as later`);
  return r.rows[0]?.["later"] === false;
}

type Row = typeof schema.approvalRequests.$inferSelect;

async function loadCard(tx: Tx, id: string): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(schema.approvalRequests)
    .where(eq(schema.approvalRequests.id, id));
  return row;
}

/** The newest open card in this chat: the only one a bare "yes" can answer. */
async function newestOpen(tx: Tx, conversationId: string, now: Date): Promise<string | undefined> {
  const [row] = await tx
    .select({ id: schema.approvalRequests.id })
    .from(schema.approvalRequests)
    .where(
      and(
        eq(schema.approvalRequests.state, "pending"),
        gt(schema.approvalRequests.expiresAt, now),
        conversationOf(conversationId),
      ),
    )
    .orderBy(desc(schema.approvalRequests.createdAt), desc(schema.approvalRequests.id))
    .limit(1);
  return row?.id;
}

const SETTLED: Record<string, string> = {
  executed: "This was already done. Don't do it again.",
  declined: "The user already said no to this.",
  failed:
    "This was tried once and failed; it won't be retried. Offer to try again with a new card.",
  approved: "This is already being done.",
  expired: "This card has expired. Make a new one by calling the tool again if they still want it.",
};

/**
 * Settles a card from the user's answer in this turn and, on yes, runs the action once. Every
 * check is code: verified sender, explicit words, newest open card in this chat, a later turn
 * than the card, unchanged action hash, and the policy again with a once-grant for this hash.
 */
export async function answerApproval(
  ctx: ToolContext,
  approvalId: string,
  answer: "yes" | "always" | "no",
): Promise<ToolResult> {
  const { userId, conversationId, turnId } = ctx.claims;
  if (ctx.claims.scope.kind !== "private" || ctx.claims.run.kind !== "interactive")
    return fail("Approvals are only answered in the user's private chat with Otie.");
  const card = await withUser(ctx.db, userId, (tx) => loadCard(tx, approvalId));
  const preview = card?.preview as Preview | undefined;
  if (!card || !preview || preview.conversationId !== conversationId)
    return fail("No such approval in this chat.");
  if (card.state !== "pending") return fail(SETTLED[card.state] ?? "This card is closed.");
  if (card.expiresAt <= ctx.now) return fail(SETTLED["expired"] ?? "Expired.");
  if (card.turnId === turnId)
    return fail("The user hasn't answered yet. Wait for their reply in a new message.");
  const said = ctx.triggers.filter(ownWords);
  if (said.length === 0) return fail("Only the user's own reply can answer a card.");

  if (answer === "no") {
    await withUser(ctx.db, userId, (tx) =>
      settleApproval(tx, { approvalId, actionHash: card.actionHash, approve: false, via: "chat" }),
    );
    return ok({ cancelled: true, tell_user: "Say briefly that you won't do it." });
  }

  const offersSite = (preview.offer ?? []).includes("site");
  if (answer === "always" && !offersSite)
    return fail('This card has no "always" option. Ask them to reply "yes" or "no".');
  if (answer === "always" && !said.some((t) => isExplicitAlways(t.text)))
    return fail('That isn\'t a clear "always". Ask them to reply "always", "yes" or "no".');
  if (answer === "yes" && !said.some((t) => isExplicitYes(t.text)))
    return fail(
      'That isn\'t a clear yes. Ask them to reply "yes" to go ahead (a 👍 or "ok" doesn\'t count for this).',
    );
  const { newest, latest, shownNow } = await withUser(ctx.db, userId, async (tx) => ({
    newest: await newestOpen(tx, conversationId, ctx.now),
    latest: await cardIsLatest(tx, conversationId, approvalId, turnId),
    shownNow:
      (
        await tx
          .select({ id: schema.outboxMessages.id })
          .from(schema.outboxMessages)
          .where(eq(schema.outboxMessages.idempotencyKey, `approval:${approvalId}:${turnId}`))
      ).length > 0,
  }));
  if (newest !== approvalId)
    return fail(
      "A newer card is waiting in this chat, so a bare yes answers that one. Ask which they meant.",
    );
  if (shownNow)
    return fail("The card was only just shown again. Wait for their reply in a new message.");
  if (!latest) {
    await withUser(ctx.db, userId, (tx) =>
      queueCard(
        tx,
        ctx,
        `approval:${approvalId}:${turnId}`,
        preview.card,
        preview.offer,
        // The card's text is the turn that raised it, not this one.
        preview.outside ? true : preview.tainted,
      ),
    );
    return fail(
      "You've said other things since the card, so their reply may be about something else. The card was sent to them again: don't add anything, wait for their answer to it.",
    );
  }

  return executeApproval(ctx, card, "chat", answer === "always" ? { standing: "site" } : {});
}

/**
 * The one way an approved card runs, whichever channel the yes came from (chat or the portal's
 * Approvals page): prepare again, check the hash is unchanged, ask the policy again with a
 * once-grant for this hash, settle the card and claim the execution in one transaction (so only
 * one channel can win), run once, record the outcome.
 */
export async function executeApproval(
  ctx: ToolContext,
  card: Row,
  via: "chat" | "portal",
  /** The user answered "always": also create the standing grant the card offered. */
  opts: { standing?: "site" } = {},
): Promise<ToolResult> {
  const { userId } = ctx.claims;
  const approvalId = card.id;
  const preview = card.preview as Preview;
  const tool = ctx.tools?.get(card.tool);
  if (!tool) return fail("That action isn't available any more.");
  // Prepare again: if anything the card showed has changed (say, the event's guests), the hash
  // no longer matches and the user must see a new card.
  const prepared = await prepareCall(tool, preview.input, ctx);
  if (!prepared.ok) return fail(prepared.error);
  const hash = actionHash(card.tool, prepared.args);
  if (hash !== card.actionHash)
    return fail(
      `Something changed since the card was sent. Call ${card.tool} again to show them a fresh card.`,
    );
  const descriptor = descriptorFor(tool, prepared.args);
  const once: Grant = {
    id: approvalId,
    capability: descriptor.capability,
    kind: "once",
    ...scopeAccount(descriptor, prepared.args),
    target: {},
    actionHash: hash,
    createdAt: ctx.now.getTime(),
    expiresAt: card.expiresAt.getTime(),
    uses: 0,
    createdVia: via,
    revoked: false,
  };
  const decision = decide(descriptor, prepared.args, {
    ...decisionContext(ctx, hash, [once]),
    ...tool.facts?.(prepared.args, ctx),
  });
  if (decision.outcome !== "auto" && decision.outcome !== "auto_notify")
    return notAllowed(decision.reason);

  const executionId = uuidv7();
  const summary =
    describeAction(tool, prepared.args, ok(null)).summary ?? preview.card.slice(0, 300);
  const started = await withUser(ctx.db, userId, async (tx) => {
    if (!(await settleApproval(tx, { approvalId, actionHash: hash, approve: true, via })))
      return false;
    await tx.insert(schema.actionExecutions).values({
      id: executionId,
      userId,
      idempotencyKey: `approval:${approvalId}`,
      approvalId,
      capability: descriptor.capability,
      tool: card.tool,
      actionHash: hash,
      // Approved actions reach other people (guests are told, mail is sent): no undo.
      summary,
    });
    if (opts.standing === "site") {
      const created = await insertSiteGrant(tx, {
        userId,
        descriptor,
        args: prepared.args,
        approvalId,
        now: ctx.now,
      });
      if (!created) throw new Error("approval: the action has no site to grant");
    }
    return true;
  });
  if (!started) return fail("This card was answered already. Don't do it again.");

  let result: ToolResult;
  try {
    result = await runTool(tool, { ...ctx, approvalId }, prepared.args);
  } catch {
    result = fail("The app didn't respond. Nothing more will be tried automatically.");
  }
  await withUser(ctx.db, userId, async (tx) => {
    await tx
      .update(schema.actionExecutions)
      .set({ status: result.ok ? "succeeded" : "failed", evidence: evidenceOf(result) })
      .where(eq(schema.actionExecutions.id, executionId));
    await finishApproval(tx, approvalId, result.ok);
  });
  return result.ok ? keepUntrusted(result, ok({ approved: true, done: result.data })) : result;
}

function scopeAccount<P>(
  descriptor: PolicyDescriptor<P>,
  args: P,
): { account: string } | undefined {
  try {
    const account = descriptor.scope(args).account;
    return account ? { account } : undefined;
  } catch {
    return undefined;
  }
}

/** What the portal shows after an answer, and what Otie says in the chat the card was sent to. */
export interface PortalAnswer {
  outcome: "done" | "declined" | "failed" | "closed";
  message: string;
}

/**
 * Yes or No on the portal's Approvals page (ADR-0010 §4: an authenticated portal session counts as
 * the user). The portal only names the card and the answer; the card, its action and the policy
 * are loaded and checked here, and the action runs through `executeApproval`, the same path as a
 * yes in chat, so answering in both places can run it at most once. `contextFor` builds the
 * context of the card's own private chat.
 */
export async function answerFromPortal(
  db: ToolContext["db"],
  userId: string,
  approvalId: string,
  answer: "yes" | "no",
  now: Date,
  contextFor: (conversationId: string, tainted: boolean) => Promise<ToolContext>,
): Promise<PortalAnswer> {
  const card = await withUser(db, userId, (tx) => loadCard(tx, approvalId));
  const preview = card?.preview as Preview | undefined;
  if (!card || !preview) return { outcome: "closed", message: "That request isn't here any more." };
  if (card.state !== "pending")
    return { outcome: "closed", message: CLOSED[card.state] ?? "That request is closed." };
  if (card.expiresAt <= now)
    return { outcome: "closed", message: "That request expired. Ask Otie again in your chat." };
  // Cards from before the taint was stored count as tainted (the stricter choice).
  const ctx = await contextFor(preview.conversationId, preview.tainted ?? true);
  const short = firstLine(preview.card);
  // Not `approval:<id>:…`: those keys are the card's own showings (see `cardIsLatest`).
  const noteKey = `portal-answer:${approvalId}`;

  if (answer === "no") {
    const declined = await withUser(db, userId, (tx) =>
      settleApproval(tx, {
        approvalId,
        actionHash: card.actionHash,
        approve: false,
        via: "portal",
      }),
    );
    if (!declined) return { outcome: "closed", message: "That request was already answered." };
    await withUser(db, userId, (tx) =>
      queueNote(tx, ctx, noteKey, `Cancelled from your Approvals page: ${short}`),
    );
    return { outcome: "declined", message: "Cancelled. Otie won't do it." };
  }

  // A yes to opening a link (OT-009) is for the chat: the page is read for the conversation, and
  // a yes here would read it where nobody sees it.
  if (card.capability === "web.read")
    return {
      outcome: "closed",
      message: "Reply yes to this one in your chat with Otie, so it can read the page there.",
    };
  const result = await executeApproval(ctx, card, "portal");
  if (result.ok) {
    await withUser(db, userId, (tx) =>
      queueNote(tx, ctx, noteKey, `Done, from your Approvals page: ${short}`),
    );
    return { outcome: "done", message: "Done." };
  }
  const after = await withUser(db, userId, (tx) => loadCard(tx, approvalId));
  if (after?.state === "failed") {
    await withUser(db, userId, (tx) =>
      queueNote(tx, ctx, noteKey, `That didn't work: ${short}\nAsk me again if you still want it.`),
    );
    return { outcome: "failed", message: "That didn't work. Ask Otie again in your chat." };
  }
  if (after && after.state !== "pending")
    return { outcome: "closed", message: CLOSED[after.state] ?? "That request is closed." };
  return {
    outcome: "closed",
    message: "Something changed since Otie asked. Ask Otie again in your chat for a fresh request.",
  };
}

const CLOSED: Record<string, string> = {
  executed: "Already done.",
  approved: "Already being done.",
  declined: "You already said no.",
  failed: "This was tried once and didn't work.",
  expired: "That request expired. Ask Otie again in your chat.",
};

const firstLine = (card: string) => (card.split("\n")[0] ?? "").replace(/\?$/, "").slice(0, 200);

/**
 * An explicit, signed-in click on the portal that is itself the person's yes to exactly this
 * action (ADR-0010 §4: an authenticated portal session counts as the user; Adarsh, 2026-10-18):
 * Undo on Home, "Give to …" or "I'll take it" on Family Week. If the policy lets it run without
 * asking, it runs like any call. If it would ask, the click is recorded as an approval answered on
 * the portal (no card is sent) and runs through `executeApproval`: prepared again, re-checked by
 * the policy with a once-grant for its hash, recorded, and run at most once.
 * `onlyIfReachesNoOne`: for a click that never said other people would be told (Undo), an action
 * that now reaches someone (guests on the event) gets the usual card instead.
 */
export async function approveByClick(
  tools: ReadonlyMap<string, RiftTool>,
  name: string,
  input: unknown,
  context: ToolContext,
  opts: { onlyIfReachesNoOne?: boolean; record?: boolean } = {},
): Promise<ToolResult> {
  const ctx: ToolContext = { ...context, tools };
  const asCard = () => callTool(tools, name, input, ctx, { record: opts.record ?? true });
  const tool = tools.get(name);
  if (!tool) return fail(`Unknown tool "${name}".`);
  if (ctx.claims.scope.kind !== "private" || ctx.claims.run.kind !== "interactive")
    return fail("This can only be done for the person themself.");
  const prepared = await prepareCall(tool, input, ctx);
  if (!prepared.ok) return fail(prepared.error);
  const descriptor = descriptorFor(tool, prepared.args);
  const hash = actionHash(name, prepared.args);
  const decision = decide(descriptor, prepared.args, {
    ...decisionContext(ctx, hash),
    ...tool.facts?.(prepared.args, ctx),
  });
  if (decision.outcome === "deny") return notAllowed(decision.reason);
  if (decision.outcome === "auto" || decision.outcome === "auto_notify") return asCard();
  if (opts.onlyIfReachesNoOne && reachesSomeone(descriptor, prepared.args)) return asCard();
  if (!tool.card) return fail("This needs the user's OK in their chat with Otie.");
  const id = uuidv7();
  const preview: Preview = {
    card: tool.card(prepared.args),
    input,
    conversationId: ctx.claims.conversationId,
    tainted: ctx.claims.tainted,
  };
  const row = await withUser(ctx.db, ctx.claims.userId, async (tx) => {
    await tx.insert(schema.approvalRequests).values({
      id,
      userId: ctx.claims.userId,
      capability: descriptor.capability,
      tool: name,
      actionHash: hash,
      preview,
      turnId: ctx.claims.turnId,
      expiresAt: new Date(ctx.now.getTime() + APPROVAL_TTL_MS),
    });
    return loadCard(tx, id);
  });
  if (!row) return fail("That couldn't be recorded. Try again.");
  return executeApproval(ctx, row, "portal");
}

/** A follow-up a yes covers by design (ADR-0010 as built, "covered by approval"). */
export interface Covered {
  approvalId: string;
  /** The tool the person approved, whose card named this follow-up. */
  approvedTool: string;
  /** The follow-up runs at most once per key (recorded as `covered:<key>`). */
  key: string;
  /** Prepared arguments the follow-up must have exactly (e.g. the event id and account). */
  expect: Readonly<Record<string, string>>;
}

/**
 * Runs a follow-up the person already said yes to (a handover's removal of their own event once
 * the other person accepts: their card or click for an ask they made, or their "Give it" to an
 * "I'll take it", recorded as an approval answered in chat) without a second card, through the policy: the
 * approval must be theirs, for `approvedTool`, and carried out; the prepared follow-up must be
 * exactly what was covered and reach nobody else; then `decide` gets a once grant derived from
 * the approval for this exact action (`coveredByApproval`). Claimed and recorded before it runs,
 * so it runs at most once. Anything that doesn't hold falls back to a normal call: a card.
 */
export async function runCovered(
  tools: ReadonlyMap<string, RiftTool>,
  name: string,
  input: unknown,
  context: ToolContext,
  cover: Covered,
): Promise<ToolResult> {
  const ctx: ToolContext = { ...context, tools };
  const { userId } = ctx.claims;
  const asCard = () => callTool(tools, name, input, ctx);
  const tool = tools.get(name);
  if (!tool) return fail(`Unknown tool "${name}".`);
  const approval = await withUser(ctx.db, userId, (tx) => loadCard(tx, cover.approvalId));
  if (
    !approval ||
    approval.userId !== userId ||
    approval.tool !== cover.approvedTool ||
    approval.state !== "executed"
  )
    return asCard();
  const prepared = await prepareCall(tool, input, ctx);
  if (!prepared.ok) return fail(prepared.error);
  const args = prepared.args as Record<string, unknown>;
  if (Object.entries(cover.expect).some(([k, v]) => args[k] !== v)) return asCard();
  const descriptor = descriptorFor(tool, prepared.args);
  if (reachesSomeone(descriptor, prepared.args)) return asCard();
  const hash = actionHash(name, prepared.args);
  const grant = coveredByApproval({
    approvalId: cover.approvalId,
    capability: descriptor.capability,
    account: scopeAccount(descriptor, prepared.args)?.account,
    actionHash: hash,
    createdAt: ctx.now.getTime(),
    expiresAt: ctx.now.getTime() + 10 * 60_000,
  });
  const decision = decide(descriptor, prepared.args, {
    ...decisionContext(ctx, hash, [grant]),
    ...tool.facts?.(prepared.args, ctx),
  });
  if (decision.outcome !== "auto" || decision.grantId !== grant.id) return asCard();

  const executionId = uuidv7();
  const claimed = await withUser(ctx.db, userId, (tx) =>
    tx
      .insert(schema.actionExecutions)
      .values({
        id: executionId,
        userId,
        idempotencyKey: `covered:${cover.key}`,
        approvalId: cover.approvalId,
        capability: descriptor.capability,
        tool: name,
        actionHash: hash,
        summary: describeAction(tool, prepared.args, ok(null)).summary,
      })
      .onConflictDoNothing({ target: schema.actionExecutions.idempotencyKey })
      .returning({ id: schema.actionExecutions.id }),
  );
  if (claimed.length === 0) return fail("This was already done. Don't do it again.");
  let result: ToolResult;
  try {
    result = await runTool(tool, ctx, prepared.args);
  } catch {
    result = fail("The app didn't respond. Nothing more will be tried automatically.");
  }
  await withUser(ctx.db, userId, (tx) =>
    tx
      .update(schema.actionExecutions)
      .set({ status: result.ok ? "succeeded" : "failed", evidence: evidenceOf(result) })
      .where(eq(schema.actionExecutions.id, executionId)),
  );
  return result.ok
    ? keepUntrusted(result, ok({ covered_by: cover.approvalId, done: result.data }))
    : result;
}

/** The action reaches other people (recipients in its scope); unreadable scope counts as yes. */
function reachesSomeone<P>(descriptor: PolicyDescriptor<P>, args: P): boolean {
  try {
    return (descriptor.scope(args).recipients ?? []).length > 0;
  } catch {
    return true;
  }
}

/** A short note in the card's chat after a portal answer, once per card. */
async function queueNote(tx: Tx, ctx: ToolContext, key: string, text: string): Promise<void> {
  await tx
    .insert(schema.outboxMessages)
    .values({
      id: uuidv7(),
      userId: ctx.claims.userId,
      conversationId: ctx.claims.conversationId,
      idempotencyKey: key,
      payload: { text },
    })
    .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
}

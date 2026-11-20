import { join } from "node:path";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { connectLinkUrl, uuidv7 } from "@rift/core";
import { choosePlanProvider, type Database, schema, type Scope, type Tx, withUser } from "@rift/db";
import { signTurnToken, type TurnClaims, V1_TOOLS } from "@rift/tools";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { type BoxNeed, type Boxes, BoxUnavailable } from "@rift/box-manager";
import { type BoxTurnOutcome, mergeLimit, runBoxTurn } from "./box-client.js";
import { buildPrompt, type PromptMessage, type PromptQuote } from "./prompt.js";

export { ROTATED_NOTE } from "./prompt.js";

export interface WorkerConfig {
  db: Database;
  turnTokenKey: string;
  /** The toolhost's MCP URL as the box reaches it. */
  toolhostUrl: string;
  /** Resolves the household box and sign-in for each turn (ADR-0016 §1a; BOX_MODE). */
  boxes: Boxes;
  /** Used when a user has no connected plan row yet (local development only). */
  devProvider?: "claude" | "codex";
  maxTurns: number;
  wallClockMs: number;
  /** Model alias passed to the CLI, e.g. "sonnet". Unset = the plan's default. */
  model?: string;
  /** Portal base URL and key for "reconnect your AI plan" links (ADR-0019 chat links). */
  reconnect?: { baseUrl: string; key: string };
  /**
   * A tainted CLI session idle this long is not resumed: the next turn starts a fresh, clean one
   * (ADR-0010 as built, session taint). Default {@link SESSION_TAINT_IDLE_MS}.
   */
  sessionTaintIdleMs?: number;
}

/**
 * Default idle gap before a tainted session is rotated: Boat's own safety auto-stop, so by then
 * the box has stopped (the warm window, ADR-0027, is shorter and adapts).
 */
export const SESSION_TAINT_IDLE_MS = 30 * 60_000;

/** A live CLI session as the worker sees it. */
export interface LiveSession {
  resumeId: string;
  taintedAt: Date | null;
  /** The last turn that used it (or when it was saved). */
  lastUsedAt: Date;
}

/**
 * Whether a turn continues the scope's session (ADR-0010 as built, session taint). Taint follows
 * the context: a tainted session taints every turn that resumes it. It ends the way the context
 * ends: a tainted session idle for `idleMs` or more is retired, and the turn starts fresh and clean.
 */
export function planSession(
  live: LiveSession | null,
  now: Date,
  idleMs: number,
): { resumeId: string | null; tainted: boolean; rotate: boolean } {
  if (!live) return { resumeId: null, tainted: false, rotate: false };
  if (!live.taintedAt) return { resumeId: live.resumeId, tainted: false, rotate: false };
  if (now.getTime() - live.lastUsedAt.getTime() >= idleMs)
    return { resumeId: null, tainted: false, rotate: true };
  return { resumeId: live.resumeId, tainted: true, rotate: false };
}

let config: WorkerConfig | undefined;
export function configureWorker(c: WorkerConfig): void {
  config = c;
}
export function cfg(): WorkerConfig {
  if (!config) throw new Error("worker not configured");
  return config;
}

const MCP_TOOLS = V1_TOOLS.map((t) => `mcp__rift__${t.name}`);
const BATCH = 20;
/** The longest a turn runs (the box agent's limit, ADR-0026). */
const TURN_MAX_MS = 15 * 60_000;
const HISTORY = 12;

export interface OpenedTurn {
  /** Routine runs set this (ADR-0010 §3); chat turns are interactive. */
  run?: TurnClaims["run"];
  turnId: string;
  conversationId: string;
  scope: Scope;
  scopeKey: string;
  provider: "claude" | "codex";
  /** A session to continue; null starts fresh. Chat turns set `resumable` instead. */
  resumeId: string | null;
  /**
   * Continue this scope's CLI session in whichever box and sign-in the turn lands on. Sessions
   * live in a sign-in's config folder, so they are keyed by box and account too (`sessionScope`).
   */
  resumable?: boolean;
  prompt: string;
  /**
   * The prompt for a fresh session that replaces a tainted one (ADR-0010 as built, session
   * taint): only the person's own typed messages as history, nothing Otie or anyone else wrote.
   */
  rotatedPrompt?: string;
  /**
   * The recent conversation in the prompt includes a tainted turn or outside words (a forward,
   * a file, someone else in a group). A clean turn then replays only the person's own words.
   */
  historyTainted?: boolean;
  tainted: boolean;
  /** Photos in this turn's messages, relative to the turn folder (`inbox/<name>`). */
  images?: string[];
  /** Documents in this turn's messages (PDF, text, converted Word/Excel), likewise. */
  documents?: string[];
  /** The MCP tools this turn may use (default: the v1 set). A profile scan has one. */
  allowedTools?: readonly string[];
  /**
   * Run only on the person's own sign-in, never a plan a parent shares: their mail would
   * otherwise land in someone else's CLI session (ADR-0023).
   */
  ownPlanOnly?: boolean;
  /**
   * What this turn needs from the box (dynamic sizing, ADR-0016 2026-10-18). Long jobs (a profile
   * scan, a school extraction) set `{ work: "long_job" }`, plus `needs: "standard"` or `"large"`
   * when they know they are heavy. Unset: chat, or `routine` for automation runs.
   */
  box?: BoxNeed;
  /**
   * A working folder of its own, relative to the workspace and under `members/`, for jobs that
   * read untrusted content (a school mail run, ADR-0024): the file tools then reach nothing of the
   * person's (inbox photos) or anyone else's. Unset: the person's or group's folder.
   */
  folder?: string;
  /**
   * Someone is waiting for an answer: a chat turn with a message (a DM, or a mention in a group)
   * rather than only reactions. If such a turn ends without a reply, Otie sends a fixed fallback
   * (`no_reply`). Unset for routines, scans and other runs, which may have nothing to say.
   */
  awaitsReply?: boolean;
  /** In a group, the channel id of the message being answered, for the fallback to quote. */
  answering?: string;
}

/** The sizing hint for a turn: its own, else what kind of run it is. */
export function boxNeedOf(turn: Pick<OpenedTurn, "box" | "run">): BoxNeed {
  return turn.box ?? { work: turn.run?.kind === "automation" ? "routine" : "chat" };
}

/**
 * One conversation's turns, one at a time (queue partitioned by conversation). Messages that arrive
 * while a turn runs are picked up by the next loop iteration, so nothing waits for a new trigger.
 */
async function conversationTurnImpl(conversationId: string, userId: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const turn = await DBOS.runStep(() => openTurn(conversationId, userId), { name: "openTurn" });
    if (!turn) return;
    await DBOS.runStep(() => setStatus(userId, turn.turnId, "dispatched"), { name: "dispatched" });
    const outcome = await DBOS.runStep(() => callBox(userId, turn), { name: "callBox" });
    await DBOS.runStep(() => finishTurn(userId, turn, outcome), { name: "finishTurn" });
  }
}

export const conversationTurn = DBOS.registerWorkflow(conversationTurnImpl, {
  name: "conversationTurn",
});

/**
 * How long an attachment may stay `pending` (the gateway downloading, handing it to the box or
 * transcribing) before turns stop waiting for it: a 10-minute note on a cold box takes minutes;
 * longer means the gateway lost it (e.g. restarted), and the turn shows it as not opened.
 */
export const MEDIA_PENDING_MS = 20 * 60_000;

type PromptMedia = NonNullable<PromptMessage["media"]>[number];

/** Stored attachments (`StoredMedia` JSON, ADR-0014 as built) → what the prompt shows. */
function mediaOf(raw: unknown, sentAt: Date, now = Date.now()): Pick<PromptMessage, "media"> {
  if (!Array.isArray(raw) || raw.length === 0) return {};
  const stale = now - sentAt.getTime() > MEDIA_PENDING_MS;
  return {
    media: raw.map((r: Partial<Record<keyof PromptMedia, unknown>>): PromptMedia => {
      const state = r.state === "pending" && stale ? "failed" : r.state;
      return {
        kind: typeof r.kind === "string" ? r.kind : "attachment",
        ...(r.voice === true ? { voice: true } : {}),
        ...(state === "saved" || state === "rejected" || state === "failed" || state === "pending"
          ? { state }
          : {}),
        ...(typeof r.path === "string" && /^inbox\/[\w.-]+$/.test(r.path) ? { path: r.path } : {}),
        ...(typeof r.seconds === "number" ? { seconds: r.seconds } : {}),
        ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
        ...(typeof r.fileName === "string" ? { fileName: r.fileName } : {}),
        ...(typeof r.mimeType === "string" ? { mimeType: r.mimeType } : {}),
      };
    }),
  };
}

/** The most images and documents the box takes in one turn (its `/turn` schema). */
const BOX_MAX_FILES = 10;
/**
 * Saved files the box reads as text: PDFs, text files and the box's Word/Excel text. Chosen by the
 * saved name, not the attachment's kind: a photo sent with WhatsApp's "Document" option keeps
 * `kind: "document"` but is saved as `.jpg` (review bot on #117).
 */
const TEXT_DOCUMENT = /\.(pdf|txt|md|csv)$/;

/**
 * Documents this turn's messages carry, relative to the turn folder (Codex reads their text), at
 * most what the box takes in one turn; the prompt's path lines still name the rest.
 */
export function documentsOf(messages: ReadonlyArray<{ media: unknown; sentAt: Date }>): string[] {
  return messages
    .flatMap(
      (x) =>
        mediaOf(x.media, x.sentAt).media?.flatMap((a) =>
          a.kind === "document" && a.state === "saved" && a.path && TEXT_DOCUMENT.test(a.path)
            ? [a.path]
            : [],
        ) ?? [],
    )
    .slice(0, BOX_MAX_FILES);
}

/** Still being handed to the box: turns wait for it rather than answer without it. */
const awaitingMedia = (x: { media: unknown; sentAt: Date }): boolean =>
  mediaOf(x.media, x.sentAt).media?.some((a) => a.state === "pending") === true;

/** Photos this turn's messages carry, relative to the turn folder (Codex image input), capped. */
function imagesOf(messages: ReadonlyArray<{ media: unknown; sentAt: Date }>): string[] {
  return messages
    .flatMap(
      (x) =>
        mediaOf(x.media, x.sentAt).media?.flatMap((a) =>
          a.kind === "image" && a.state === "saved" && a.path ? [a.path] : [],
        ) ?? [],
    )
    .slice(0, BOX_MAX_FILES);
}

async function openTurn(conversationId: string, userId: string): Promise<OpenedTurn | null> {
  const { db, devProvider } = cfg();
  return withUser(db, userId, async (tx) => {
    const [conv] = await tx
      .select()
      .from(schema.conversations)
      .where(eq(schema.conversations.id, conversationId));
    if (!conv) return null;
    const m = schema.messages;
    const pending = await tx
      .select()
      .from(m)
      .where(
        and(
          eq(m.conversationId, conversationId),
          eq(m.direction, "inbound"),
          isNull(m.turnId),
          eq(m.addressedToRift, true),
          isNull(m.deletedAt),
        ),
      )
      .orderBy(asc(m.sentAt))
      .limit(BATCH);
    // Stop before a message whose attachment the gateway is still handing over (ADR-0014): its
    // own turn follows once it settles, so later messages wait rather than overtake it.
    const cut = pending.findIndex(awaitingMedia);
    if (cut >= 0) pending.splice(cut);
    if (pending.length === 0) return null;

    const provider = (await choosePlanProvider(tx, userId)) ?? devProvider;
    if (!provider) return null; // No plan: onboarding model path (ADR-0005), not in this build yet.

    const turnId = uuidv7();
    const scope: Scope = conv.groupId
      ? { kind: "group", groupId: conv.groupId }
      : { kind: "private" };
    const scopeKey = conv.groupId ? `group:${conv.groupId}` : "me";
    await tx.insert(schema.turns).values({ id: turnId, userId, conversationId, provider });
    for (const p of pending) await tx.update(m).set({ turnId }).where(eq(m.id, p.id));

    const history = await tx
      .select()
      .from(m)
      .where(
        and(eq(m.conversationId, conversationId), lt(m.sentAt, pending[0]?.sentAt ?? new Date())),
      )
      .orderBy(desc(m.sentAt))
      .limit(HISTORY);
    // Does the history replay outside content? Outside words in it, or a tainted turn (from its
    // start or a tool, `turns.tainted_at`) that ran while it was written. A turn runs at most 15
    // minutes, so a turn started that long before the oldest message may have replied inside it.
    const oldest = history.at(-1)?.sentAt;
    const outsideWords = history.some(
      (x) =>
        x.forwarded ||
        x.untrustedSource !== null ||
        (x.direction === "inbound" && x.senderUserId !== userId) ||
        mediaOf(x.media, x.sentAt).media?.some((a) => a.state === "saved" && a.kind !== "audio"),
    );
    const taintedTurns = oldest
      ? await tx
          .select({ id: schema.turns.id })
          .from(schema.turns)
          .where(
            and(
              eq(schema.turns.conversationId, conversationId),
              isNotNull(schema.turns.taintedAt),
              gte(schema.turns.createdAt, new Date(oldest.getTime() - TURN_MAX_MS)),
            ),
          )
          .limit(1)
      : [];
    const historyTainted = outsideWords || taintedTurns.length > 0;
    const [user] = await tx.select().from(schema.users).where(eq(schema.users.id, userId));
    const facts = conv.groupId
      ? []
      : await tx
          .select({ statement: schema.memoryFacts.statement, status: schema.memoryFacts.status })
          .from(schema.memoryFacts)
          // Facts saved in a tainted turn stay out of the prompt: they reach the model only through
          // memory_search, which taints the turn that reads them (ADR-0010 as built).
          .where(
            sql`not exists (
            select 1 from app.memory_fact_sources fs
            join app.source_refs sr on sr.id = fs.source_id
            where fs.fact_id = ${schema.memoryFacts.id} and sr.tainted_turn
          ) and not exists (
            select 1 from app.source_refs ps
            where ps.id = ${schema.memoryFacts.primarySourceId} and ps.tainted_turn
          )`,
          )
          .orderBy(desc(schema.memoryFacts.lastSeenAt))
          .limit(30);

    // WhatsApp replies: the quoted message, looked up in this conversation only.
    const replyIds = [
      ...new Set(pending.map((p) => p.replyToChannelMessageId).filter((id) => id !== null)),
    ];
    const quotedRows =
      replyIds.length === 0
        ? []
        : await tx
            .select()
            .from(m)
            .where(
              and(eq(m.conversationId, conversationId), inArray(m.channelMessageId, replyIds)),
            );
    const quotes = new Map(
      quotedRows.map((q): [string, PromptQuote] => {
        const mine = q.senderUserId === userId;
        return [
          q.channelMessageId,
          {
            who: q.direction === "outbound" ? "Otie" : mine ? "User" : "Group member",
            text: q.text,
            untrusted:
              q.untrustedSource !== null || (q.direction === "inbound" && (!mine || q.forwarded)),
            ...(q.deletedAt ? { deleted: true } : {}),
          },
        ];
      }),
    );
    const quoteOf = (x: typeof m.$inferSelect): Pick<PromptMessage, "quote"> =>
      x.replyToChannelMessageId
        ? { quote: quotes.get(x.replyToChannelMessageId) ?? "missing" }
        : {};
    const toPrompt = (x: typeof m.$inferSelect): PromptMessage => ({
      direction: x.direction,
      text: x.text,
      ...mediaOf(x.media, x.sentAt),
      forwarded: x.forwarded,
      sentAt: x.sentAt,
      ...(x.reaction ? { reaction: x.reaction } : {}),
      ...(x.revisionOf ? { edited: true } : {}),
      ...(x.deletedAt ? { deleted: true } : {}),
      ...(x.untrustedSource
        ? {
            outside:
              x.untrustedSource === "approval card"
                ? ("approval card" as const)
                : ("school portal" as const),
          }
        : {}),
      ...(conv.groupId && x.senderUserId !== userId && x.direction === "inbound"
        ? { sender: "Group member" }
        : {}),
    });
    const [member] = await tx
      .select({ style: schema.householdMembers.style })
      .from(schema.householdMembers)
      .where(eq(schema.householdMembers.userId, userId));
    const base = {
      userName: user?.displayName ?? null,
      style: member?.style ?? null,
      timeZone: user?.timeZone ?? "Asia/Singapore",
      timeZoneAssumed: !user || user.timeZoneSource === "default",
      now: new Date(),
      isGroup: Boolean(conv.groupId),
      profile: facts.map((f) =>
        f.status === "confirmed" ? f.statement : `${f.statement} (inferred)`,
      ),
      incoming: pending.map((p) => ({ ...toPrompt(p), ...quoteOf(p) })),
    };
    const prompt = buildPrompt({ ...base, history: history.toReversed().map(toPrompt) });
    // The person's own typed words only: no forwards, files, reactions, other people or Otie.
    const ownWords = history.filter(
      (x) =>
        x.direction === "inbound" &&
        x.senderUserId === userId &&
        !x.forwarded &&
        !x.reaction &&
        !mediaOf(x.media, x.sentAt).media?.some((a) => a.kind !== "audio"),
    );
    const rotatedPrompt = buildPrompt({
      ...base,
      history: ownWords.toReversed().map(toPrompt),
      rotated: true,
    });
    // A photo or PDF may carry anyone's words (a circular, a screenshot), so it taints the turn.
    const images = imagesOf(pending);
    const documents = documentsOf(pending);
    const files = pending.some((p) =>
      mediaOf(p.media, p.sentAt).media?.some((a) => a.state === "saved" && a.kind !== "audio"),
    );
    // A bare reaction usually needs no reply (the prompt says call no tool), so it waits for none.
    const awaitsReply = pending.some((p) => !p.reaction);
    const answered = pending.findLast((p) => !p.reaction);
    const answering = conv.groupId
      ? (answered?.revisionOf ?? answered?.channelMessageId)
      : undefined;
    const tainted =
      Boolean(conv.groupId) ||
      files ||
      pending.some((p) => p.forwarded) ||
      [...quotes.values()].some((q) => q.untrusted);
    return {
      turnId,
      conversationId,
      scope,
      scopeKey,
      provider,
      resumeId: null,
      resumable: true,
      prompt,
      rotatedPrompt,
      historyTainted,
      tainted,
      awaitsReply,
      ...(answering ? { answering } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(documents.length > 0 ? { documents } : {}),
    };
  });
}

async function setStatus(userId: string, turnId: string, status: "dispatched"): Promise<void> {
  await withUser(cfg().db, userId, (tx) =>
    tx.update(schema.turns).set({ status }).where(eq(schema.turns.id, turnId)),
  );
}

/**
 * Calls the box at most once per turn: the status moves dispatched → running atomically, and a
 * replayed step that finds it already running reports `interrupted` instead of calling again.
 */
export async function callBox(userId: string, turn: OpenedTurn): Promise<BoxTurnOutcome> {
  const c = cfg();
  const claimed = await withUser(c.db, userId, (tx) =>
    tx
      .update(schema.turns)
      .set({ status: "running" })
      .where(and(eq(schema.turns.id, turn.turnId), eq(schema.turns.status, "dispatched")))
      .returning({ id: schema.turns.id }),
  );
  if (claimed.length === 0)
    return { status: "interrupted", errorCode: "recovered", toolCalls: [], timings: {} };

  // The household box, started on demand (a cold start can add seconds, ADR-0016 §6a), and the
  // sign-in this turn runs on: the user's own plan, else the household-shared one (ADR-0005).
  let target: Awaited<ReturnType<Boxes["forTurn"]>>;
  try {
    target = await c.boxes.forTurn(userId, turn.provider, boxNeedOf(turn));
  } catch (error) {
    if (!(error instanceof BoxUnavailable)) throw error;
    return { status: "error", errorCode: `box_${error.reason}`, toolCalls: [], timings: {} };
  }
  if (!target) return { status: "error", errorCode: "no_plan", toolCalls: [], timings: {} };
  if (turn.ownPlanOnly && target.account !== userId) {
    await c.boxes.release(target.endpoint).catch(() => undefined);
    return { status: "error", errorCode: "not_own_plan", toolCalls: [], timings: {} };
  }
  const folder =
    turn.folder ??
    (turn.scope.kind === "group" ? join("groups", turn.scope.groupId) : join("members", userId));
  const scope = sessionScope(turn.scopeKey, target.endpoint.boxId, target.account);
  const session = turn.resumable
    ? await withUser(c.db, userId, async (tx) => {
        const s = schema.cliSessions;
        const live = and(eq(s.provider, turn.provider), eq(s.scope, scope), isNull(s.retiredAt));
        const [row] = await tx
          .select({
            resumeId: s.resumeId,
            taintedAt: s.taintedAt,
            lastUsedAt: s.lastUsedAt,
            createdAt: s.createdAt,
          })
          .from(s)
          .where(live);
        const plan = planSession(
          row ? { ...row, lastUsedAt: row.lastUsedAt ?? row.createdAt } : null,
          new Date(),
          c.sessionTaintIdleMs ?? SESSION_TAINT_IDLE_MS,
        );
        if (plan.rotate) await tx.update(s).set({ retiredAt: new Date() }).where(live);
        return plan;
      })
    : { resumeId: turn.resumeId, tainted: false, rotate: false };
  const resumeId = session.resumeId;
  // A resumed tainted session still holds outside content: the whole turn is tainted.
  const tainted = turn.tainted || session.tainted;
  // A clean turn must not get outside content back through the replayed history: after a
  // rotation, or in a fresh or clean session (another box or sign-in) whose history has some,
  // it gets only the person's own words. A tainted turn keeps the full history.
  const ownWordsOnly = session.rotate || (!tainted && turn.historyTainted === true);
  // Recorded on the turn too, so later turns see it in their history check.
  if (tainted)
    await withUser(c.db, userId, (tx) =>
      tx
        .update(schema.turns)
        .set({ taintedAt: sql`coalesce(${schema.turns.taintedAt}, now())` })
        .where(eq(schema.turns.id, turn.turnId)),
    );
  const turnToken = await signTurnToken(
    {
      userId,
      turnId: turn.turnId,
      conversationId: turn.conversationId,
      scope: turn.scope,
      tainted,
      run: turn.run ?? { kind: "interactive" },
    },
    c.turnTokenKey,
  );
  const run = {
    provider: turn.provider,
    account: target.account,
    mode: "queue" as const,
    cwd: join(target.endpoint.workspaceRoot, folder),
    maxTurns: c.maxTurns,
    wallClockMs: c.wallClockMs,
    ...(c.model && turn.provider === "claude" ? { model: c.model } : {}),
  };
  try {
    const first = await runBoxTurn(target.endpoint, {
      ...run,
      turnId: turn.turnId,
      prompt: ownWordsOnly ? (turn.rotatedPrompt ?? turn.prompt) : turn.prompt,
      ...(resumeId ? { resumeId } : {}),
      mcp: { url: c.toolhostUrl, turnToken },
      allowedTools: [...(turn.allowedTools ?? MCP_TOOLS)],
      // Claude opens photos with its Read tool from the prompt's path; Codex takes image input.
      ...(turn.provider === "codex" && turn.images?.length
        ? { images: turn.images.map((p) => join(target.endpoint.workspaceRoot, folder, p)) }
        : {}),
      // Codex can't open files: the box adds the documents' text to its prompt (ADR-0014 gap).
      ...(turn.provider === "codex" && turn.documents?.length
        ? {
            documents: turn.documents.map((p) => join(target.endpoint.workspaceRoot, folder, p)),
          }
        : {}),
    });
    const outcome = (await silent(userId, turn, first))
      ? await nudge(userId, turn, first, (t) =>
          runBoxTurn(target.endpoint, {
            ...run,
            turnId: uuidv7(), // The box agent refuses a turn id it is still finishing.
            prompt: NUDGE_PROMPT,
            resumeId: first.sessionId ?? "",
            mcp: { url: c.toolhostUrl, turnToken: t },
            allowedTools: [...REPLY_TOOLS],
          }),
        )
      : first;
    return {
      ...outcome,
      account: target.account,
      session: { scope, resumedFrom: resumeId, tainted },
    };
  } finally {
    await c.boxes.release(target.endpoint).catch(() => undefined);
  }
}

/**
 * What the model is told when it ended a turn without answering someone who is waiting (a ChatGPT
 * plan did, twice, after a memory search: OT-054). Fixed words; only the reply tools are open, so
 * nothing the first run did is done again.
 */
export const NUDGE_PROMPT =
  "You ended your last turn without answering the user, and they are still waiting. Answer their last message now with send_to_user, using what you already found. If you couldn't find what they asked for, say so plainly. Don't repeat anything you already did.";

/** The model finished, someone is waiting, and nothing reached them: worth asking it once more. */
async function silent(userId: string, turn: OpenedTurn, outcome: BoxTurnOutcome): Promise<boolean> {
  if (outcome.status !== "success" || !turn.awaitsReply || !outcome.sessionId) return false;
  return withUser(
    cfg().db,
    userId,
    async (tx) => (await turnStillAsked(tx, turn)) && !(await turnReplied(tx, turn)),
    turn.scope,
  );
}

/**
 * Asks the model once more, in the session it just used, to answer (`run` runs it with a fresh turn
 * token). The turn's taint so far, a tool's included, carries over. The first run's outcome stands,
 * with the second's tool calls added: if this one fails too, `finishTurn` sends the fallback.
 */
async function nudge(
  userId: string,
  turn: OpenedTurn,
  first: BoxTurnOutcome,
  run: (turnToken: string) => Promise<BoxTurnOutcome>,
): Promise<BoxTurnOutcome> {
  const c = cfg();
  const [row] = await withUser(c.db, userId, (tx) =>
    tx
      .select({ taintedAt: schema.turns.taintedAt })
      .from(schema.turns)
      .where(eq(schema.turns.id, turn.turnId)),
  );
  const turnToken = await signTurnToken(
    {
      userId,
      turnId: turn.turnId,
      conversationId: turn.conversationId,
      scope: turn.scope,
      tainted: turn.tainted || Boolean(row?.taintedAt),
      run: turn.run ?? { kind: "interactive" },
    },
    c.turnTokenKey,
  );
  // A broken stream comes back as `box_stream` (box-client); anything else that throws must not
  // drop the first run's outcome either, so the person gets the fallback, never a turn left running.
  const second: BoxTurnOutcome = await run(turnToken).catch(() => ({
    status: "error",
    errorCode: "nudge_threw",
    toolCalls: [],
    timings: {},
  }));
  // Signed out between the two runs: the turn ends as a sign-out, so the person gets the
  // reconnect link and the plan is marked (finishTurn), not "stopped without an answer".
  const signedOut =
    second.errorCode === "auth_required"
      ? { status: "error" as const, errorCode: "auth_required" }
      : {};
  const failedTools = [...(first.failedTools ?? []), ...(second.failedTools ?? [])];
  const limited =
    first.limitedUntil === undefined && second.limitedUntil === undefined
      ? {}
      : { limitedUntil: mergeLimit(first.limitedUntil, second.limitedUntil ?? null) };
  return {
    ...first,
    toolCalls: [...first.toolCalls, ...second.toolCalls],
    ...(failedTools.length > 0 ? { failedTools } : {}),
    ...((second.sessionId ?? first.sessionId)
      ? { sessionId: second.sessionId ?? first.sessionId }
      : {}),
    ...limited,
    ...signedOut,
    nudge: {
      status: second.status,
      ...(second.errorCode ? { errorCode: second.errorCode } : {}),
      ...(second.timings.totalMs === undefined ? {} : { totalMs: second.timings.totalMs }),
      ...(second.stream ? { stream: second.stream } : {}),
    },
  };
}

async function finishTurn(
  userId: string,
  turn: OpenedTurn,
  outcome: BoxTurnOutcome,
): Promise<void> {
  await withUser(
    cfg().db,
    userId,
    async (tx) => {
      // The agent finished, someone is waiting, and nothing reached them: every reply tool was
      // refused or failed, or none was called. Never silence: a fixed line goes out instead.
      const noReply =
        outcome.status === "success" &&
        turn.awaitsReply &&
        (await turnStillAsked(tx, turn)) &&
        !(await turnReplied(tx, turn))
          ? noReplyReason(outcome)
          : null;
      const status = noReply ? "no_reply" : turnStatusOf(outcome);
      await tx
        .update(schema.turns)
        .set({ status, outcome: { ...outcome, ...(noReply ? { noReply } : {}) } })
        .where(eq(schema.turns.id, turn.turnId));
      if (noReply) await sendNoReplyFallback(tx, userId, turn, noReply);
      const scope = outcome.session?.scope ?? turn.scopeKey;
      const resumedFrom = outcome.session ? outcome.session.resumedFrom : turn.resumeId;
      const s = schema.cliSessions;
      const live = and(eq(s.provider, turn.provider), eq(s.scope, scope), isNull(s.retiredAt));
      const now = new Date();
      if (outcome.sessionId && outcome.sessionId !== resumedFrom) {
        await tx.update(s).set({ retiredAt: now }).where(live);
        await tx.insert(s).values({
          id: uuidv7(),
          userId,
          provider: turn.provider,
          scope,
          resumeId: outcome.sessionId,
        });
      }
      // The session now holds this turn's context: if the turn was tainted (from the start, by a
      // resumed session, or by a tool mid-turn: `turns.tainted_at`), so is the session.
      if (outcome.sessionId || resumedFrom) {
        const [row] = await tx
          .select({ taintedAt: schema.turns.taintedAt })
          .from(schema.turns)
          .where(eq(schema.turns.id, turn.turnId));
        const tainted = (outcome.session?.tainted ?? turn.tainted) || Boolean(row?.taintedAt);
        await tx
          .update(s)
          .set({
            lastUsedAt: now,
            ...(tainted ? { taintedAt: sql`coalesce(${s.taintedAt}, ${now})` } : {}),
          })
          .where(live);
      }
      // A turn that already answered and then failed (say, the CLI never reported it was done)
      // needs no "something went wrong" under its answer. A sign-out still gets its link.
      const note =
        outcome.status !== "success" &&
        outcome.errorCode !== "auth_required" &&
        (await turnReplied(tx, turn))
          ? null
          : noteFor(
              outcome,
              reconnectLink(userId, turn),
              outcome.errorCode === "auth_required" ? await otherPlan(tx, turn.provider) : null,
              turn.provider,
            );
      if (note) {
        await tx
          .insert(schema.outboxMessages)
          .values({
            id: uuidv7(),
            userId,
            conversationId: turn.conversationId,
            idempotencyKey: `${turn.turnId}:note`,
            payload: { text: note },
          })
          .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
      }
    },
    turn.scope,
  );
  await recordPlanLimit(userId, turn.provider, outcome);
  // Further messages get the reconnect link from the gateway until the plan is back.
  if (outcome.errorCode === "auth_required")
    await withUser(cfg().db, userId, (tx) => markPlanSignedOut(tx, userId, turn.provider));
}

/**
 * At its usage limit (or usable again), after any turn (chat or background): the user's own plan
 * is skipped for their next turns until the reset, so a second plan takes over (ADR-0005, choosing
 * between two plans). A shared plan's row is its owner's: it isn't marked from someone else's turn.
 */
export async function recordPlanLimit(
  userId: string,
  provider: "claude" | "codex",
  outcome: BoxTurnOutcome,
): Promise<void> {
  if (outcome.limitedUntil === undefined || outcome.account !== userId) return;
  const until = outcome.limitedUntil ? new Date(outcome.limitedUntil) : null;
  await withUser(cfg().db, userId, (tx) =>
    tx
      .update(schema.aiPlans)
      .set({ limitedUntil: until })
      .where(
        and(
          eq(schema.aiPlans.ownerUserId, userId),
          eq(schema.aiPlans.provider, provider),
          ne(schema.aiPlans.status, "removed"),
        ),
      ),
  );
}

/** A finished turn's status from the box's outcome (a chat turn may also end `no_reply`). */
export function turnStatusOf(outcome: BoxTurnOutcome): "completed" | "interrupted" | "failed" {
  return outcome.status === "success"
    ? "completed"
    : outcome.status === "interrupted"
      ? "interrupted"
      : "failed";
}

/**
 * Marks the person's own plan signed out after a run that failed `auth_required` (call inside
 * `withUser`). Returns the plan only when this call moved it from connected, so a caller can tell
 * the person once per sign-out; null if it was already signed out or isn't theirs.
 */
export async function markPlanSignedOut(
  tx: Tx,
  userId: string,
  provider: "claude" | "codex",
): Promise<{ id: string; signedInAt: Date | null } | null> {
  const [plan] = await tx
    .update(schema.aiPlans)
    .set({ status: "signed_out" })
    .where(
      and(
        eq(schema.aiPlans.ownerUserId, userId),
        eq(schema.aiPlans.provider, provider),
        eq(schema.aiPlans.status, "connected"),
      ),
    )
    .returning({ id: schema.aiPlans.id, signedInAt: schema.aiPlans.signedInAt });
  return plan ?? null;
}

/**
 * The fallback's words, by why nothing reached the person: fixed lines written here, naming the
 * plan, so no model or tool text ever reaches it. They say what happened (a bare "couldn't finish"
 * left testers unsure whether Otie itself was broken, OT-054).
 */
export function noReplyText(noReply: NoReply, provider: string): string {
  const ai = PLAN_NAME[provider] ?? "The AI";
  if (noReply.reason === "reply_failed")
    return "Sorry, I had an answer for you but it couldn't be sent. Please send your message again.";
  return noReply.nudged
    ? `Sorry, ${ai} stopped without giving me an answer for you, even after I asked it again. Please send your message again.`
    : `Sorry, ${ai} stopped without giving me an answer for you. Please send your message again.`;
}

/** The tools that answer the person in their chat (an approval card counts too, by its row). */
const REPLY_TOOLS = new Set(["send_to_user", "react_to_message"].map((t) => `mcp__rift__${t}`));

export interface NoReply {
  /** `reply_failed`: a reply tool was called but nothing was queued; `no_reply_tool`: none was. */
  reason: "reply_failed" | "no_reply_tool";
  replyCalls: number;
  replyErrors: number;
  /** The model ran a reply nudge (asked once more to answer), and still didn't. */
  nudged: boolean;
}

function noReplyReason(outcome: BoxTurnOutcome): NoReply {
  const replyCalls = outcome.toolCalls.filter((t) => REPLY_TOOLS.has(t)).length;
  const replyErrors = (outcome.failedTools ?? []).filter((t) => REPLY_TOOLS.has(t)).length;
  return {
    reason: replyCalls > 0 ? "reply_failed" : "no_reply_tool",
    replyCalls,
    replyErrors,
    // Only a nudge the model actually ran: one that never reached it (a broken stream, the box)
    // asked nothing again.
    nudged: outcome.nudge?.status === "success",
  };
}

/**
 * Whether any message the turn answers is still there: one the person deleted for everyone while
 * the turn ran needs no answer, so a turn that rightly said nothing gets no fallback (live run 2:
 * "Sorry, I couldn't finish that" under a message deleted right after sending).
 */
async function turnStillAsked(tx: Tx, turn: OpenedTurn): Promise<boolean> {
  const m = schema.messages;
  const r = await tx.execute(sql`
    select exists (
      select 1 from ${m}
      where ${m.turnId} = ${turn.turnId} and ${m.direction} = 'inbound' and ${m.deletedAt} is null
    ) as asked`);
  return r.rows[0]?.["asked"] === true;
}

/**
 * Whether the turn queued anything for the person: a message or reaction (`<turn>:…`, the tools'
 * key), or an approval card it raised or showed again. A row the gateway already failed or
 * blocked never reached them. The worker's own `:note` and `:no_reply` rows don't count.
 */
async function turnReplied(tx: Tx, turn: OpenedTurn): Promise<boolean> {
  const o = schema.outboxMessages;
  const own = `${turn.turnId}:%`;
  const r = await tx.execute(sql`
    select exists (
      select 1 from ${o}
      where ${o.conversationId} = ${turn.conversationId}
        and ${o.status} not in ('failed', 'blocked')
        and (
          (${o.idempotencyKey} like ${own}
            and ${o.idempotencyKey} not in (${`${turn.turnId}:note`}, ${`${turn.turnId}:no_reply`}))
          or ${o.idempotencyKey} like ${`approval:%:${turn.turnId}`}
          or ${o.idempotencyKey} in (
            select 'approval:' || a.id from ${schema.approvalRequests} a
            where a.turn_id = ${turn.turnId})
        )
    ) as replied`);
  return r.rows[0]?.["replied"] === true;
}

/**
 * The fallback for a `no_reply` turn: once per turn (its idempotency key), through the outbox and
 * so the gateway's reply-first and group gates, quoting the mention in a group. The audit row
 * names the turn and why, nothing else.
 */
async function sendNoReplyFallback(
  tx: Tx,
  userId: string,
  turn: OpenedTurn,
  noReply: NoReply,
): Promise<void> {
  const queued = await tx
    .insert(schema.outboxMessages)
    .values({
      id: uuidv7(),
      userId,
      conversationId: turn.conversationId,
      idempotencyKey: `${turn.turnId}:no_reply`,
      payload: {
        text: noReplyText(noReply, turn.provider),
        ...(turn.answering ? { replyTo: turn.answering } : {}),
      },
    })
    .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey })
    .returning({ id: schema.outboxMessages.id });
  if (queued.length === 0) return;
  await tx.insert(schema.auditEvents).values({
    id: uuidv7(),
    userId,
    actor: "system",
    type: "turn.no_reply",
    data: { turn: turn.turnId, ...noReply },
  });
}

/**
 * The CLI session key: the conversation scope plus the box and sign-in, because a session lives in
 * that sign-in's config folder. A member who moves from the household plan to their own, or a box
 * rebuilt after its disk was lost, starts a fresh session instead of resuming one that isn't there.
 */
export function sessionScope(scopeKey: string, boxId: string | null, account: string): string {
  return `${scopeKey}|${boxId ?? "shared"}|${account}`;
}

/** A link to reconnect the AI plan, for the person's own chat only. */
function reconnectLink(userId: string, turn: OpenedTurn): string | null {
  return turn.scope.kind === "private" ? planLink(userId, turn.conversationId) : null;
}

/** The reconnect link for the person's own chat `conversationId`; null if links aren't set up. */
function planLink(userId: string, conversationId: string): string | null {
  const r = cfg().reconnect;
  if (!r) return null;
  return connectLinkUrl(r.baseUrl, r.key, { userId, app: "plan", conversationId }, Date.now());
}

const PLAN_NAME: Record<string, string> = { claude: "Claude", codex: "ChatGPT" };

/**
 * Another connected plan this person's next turn can use (their own or one shared with them, as
 * row security shows it), other than the one that just signed out. Null if there is none.
 */
async function otherPlan(tx: Tx, provider: "claude" | "codex"): Promise<string | null> {
  const [p] = await tx
    .select({ provider: schema.aiPlans.provider })
    .from(schema.aiPlans)
    .where(and(eq(schema.aiPlans.status, "connected"), ne(schema.aiPlans.provider, provider)))
    .limit(1);
  return p?.provider ?? null;
}

/** The plan's CLI failed mid-answer (agent-driver error codes), as opposed to Otie's own parts. */
const CLI_FAILURES = new Set([
  "process_exited",
  "protocol_error",
  "spawn_failed",
  "crash_loop",
  "no_result",
]);

/** What the user hears when a turn couldn't finish, so they're never left waiting in silence. */
function noteFor(
  outcome: BoxTurnOutcome,
  reconnect: string | null,
  other: string | null = null,
  provider?: string,
): string | null {
  if (outcome.status === "success") return null;
  // Signed out with another plan still connected: the next message runs on it (ADR-0005), so
  // don't say Otie can't answer. This turn is not re-run.
  if (outcome.errorCode === "auth_required" && other) {
    const was = PLAN_NAME[provider ?? ""] ?? "AI";
    const next = PLAN_NAME[other] ?? "your other plan";
    return reconnect
      ? `Your ${was} plan is signed out, so I couldn't answer that. Send it again and I'll use ${next}. To reconnect ${was}: ${reconnect}`
      : `I was signed out of one AI plan, so I couldn't answer that. Ask me again and I'll use ${next}.`;
  }
  if (outcome.errorCode === "auth_required")
    return reconnect
      ? `I've been signed out of your AI account, so I can't answer just now. Reconnect it here, it takes a minute: ${reconnect}`
      : "I've been signed out of the AI account I use here. Message me privately and I'll send you a link to reconnect.";
  if (outcome.errorCode === "recovered")
    return "Sorry, I lost track of your last message while restarting. Could you send it again?";
  // Say what failed, so nobody wonders whether it was them or Otie as a whole (OT-054).
  if (outcome.errorCode === "box_stream")
    return "Sorry, I was cut off while answering that. It's a problem on my side, not yours: please send it again in a minute.";
  if (outcome.errorCode?.startsWith("box_") || outcome.errorCode?.startsWith("http_5"))
    return "Sorry, I couldn't start up in time to answer that. It's a problem on my side, not yours: please send it again in a minute.";
  if (outcome.errorCode === "turn_timeout")
    return "Sorry, that took me too long and I had to stop. Please send it again, or split it into smaller asks.";
  const ai = PLAN_NAME[provider ?? ""];
  return ai && CLI_FAILURES.has(outcome.errorCode ?? "")
    ? `Sorry, ${ai} ran into a problem while answering that. Please send it again in a moment.`
    : "Sorry, something went wrong on my side. Could you try again in a moment?";
}

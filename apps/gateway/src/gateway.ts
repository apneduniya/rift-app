import {
  type CanMessage,
  type ChannelAdapter,
  type InboundEvent,
  type MembershipEvent,
  mayMessage,
  type OutboundMessage,
  type SendTarget,
  timeZoneForNumber,
  WhatsAppNotConnected,
} from "@rift/channels";
import { createHash, randomBytes } from "node:crypto";
import type { BoxEndpoint, BoxNeed } from "@rift/box-manager";
import {
  connectLinkUrl,
  findLinkCodes,
  handoverAnswerMessages,
  HANDOVER_ASK,
  HANDOVER_TAKE_ASK,
  looksLikeLinkMessage,
  type StoredMedia,
  uuidv7,
} from "@rift/core";
import {
  answerInviteRenewal,
  answerWeekHandover,
  claimOutbox,
  confirmGroup,
  type Database,
  failStaleMedia,
  finishOutbox,
  groupLeft,
  guessTimeZone,
  hasMessagedRift,
  hashCode,
  lastPrivateOutbound,
  linkWhatsApp,
  openChat,
  openWeekHandover,
  optState,
  pendingGroup,
  recordEdit,
  recordInbound,
  redactInbound,
  resolveIdentity,
  schema,
  setMessageMedia,
  setOptedOut,
  syncGroup,
  withSystem,
  withUser,
} from "@rift/db";
import { eq } from "drizzle-orm";
import type { GatewayStats } from "./health.js";
import {
  handOff,
  MEDIA_STALE_MS,
  type MediaOutcome,
  needsHandoff,
  planMedia,
  withoutPending,
} from "./media.js";
import { pastedSecretReply, scrubSecrets } from "./secrets.js";
import { OPT_REPLIES, optKeyword } from "./opt-out.js";
import { pageForLatestUpdate } from "./page-reply.js";
import { answerSummaryShortcut, summaryShortcut } from "./summary-reply.js";
import { DailyCapReached, DailySendCap } from "./send-cap.js";
import { ChatPresence, type PresenceOptions } from "./presence.js";
import {
  SCRIPT_DAILY_CAP,
  type ScriptLinks,
  type ScriptState,
  scriptReply,
  setupLine,
} from "./setup-script.js";
import type { BoxWaker } from "./wake.js";

/**
 * Senders seen in the last few minutes, kept in memory only. Lets Rift answer someone who just
 * wrote in (the setup script's replies) without storing anything about them.
 */
export class RecentSenders {
  private readonly seen = new Map<string, number>();
  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}
  add(id: string): void {
    this.seen.set(id, this.now() + this.ttlMs);
  }
  has(id: string): boolean {
    const until = this.seen.get(id);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.seen.delete(id);
    return false;
  }

  /**
   * The gateway's own STOP/START/reminder answers being sent right now, by idempotency key
   * (OT-002): the only messages the gate lets through to an opted-out number.
   */
  private readonly optReplies = new Set<string>();
  async optReply<T>(idempotencyKey: string, send: () => Promise<T>): Promise<T> {
    this.optReplies.add(idempotencyKey);
    try {
      return await send();
    } finally {
      this.optReplies.delete(idempotencyKey);
    }
  }
  isOptReply(idempotencyKey: string | undefined): boolean {
    return idempotencyKey !== undefined && this.optReplies.has(idempotencyKey);
  }
}

/** The box sizing hint for a message's attachments: a voice note to transcribe, or plain work. */
export function mediaNeed(media: readonly Pick<StoredMedia, "mimeType" | "state">[]): BoxNeed {
  const voice = media.some((m) => m.state === "pending" && m.mimeType.startsWith("audio/"));
  return { work: voice ? "transcription" : "chat" };
}

/**
 * The reply-first gate for adapters: may Rift message this target? Only if they messaged Rift
 * (database, or just now) — never on the agent's say-so (ADR-0002 §3). Pass as `canMessage`.
 */
export function replyFirstGate(db: Database, recent: RecentSenders): CanMessage {
  return async (target, idempotencyKey) => {
    const isGroup = Boolean(target.groupId);
    const id = target.groupId ?? target.to;
    const messaged =
      (!isGroup && recent.has(id)) ||
      (await withSystem(db, (tx) => hasMessagedRift(tx, target.channel, id, isGroup)));
    // STOP (OT-002): refused, except the gateway's own fixed answer to what they just sent (the
    // STOP confirmation, START, the reminder). The outbox drops every row to them first.
    const optedOut =
      !isGroup &&
      !recent.isOptReply(idempotencyKey) &&
      (await withSystem(db, (tx) => optState(tx, target.channel, id))) === "out";
    return mayMessage({ hasMessagedRift: messaged, optedOut });
  };
}

/**
 * Enqueues a conversation turn on the worker (DBOS client in production). `key` makes it a turn of
 * its own instead of joining one already queued (a message whose attachment just settled).
 * `forward`: the turn waits a few seconds, so the note sent with a forward joins it (OT-003).
 */
export type TurnEnqueuer = (
  conversationId: string,
  userId: string,
  opts?: { key?: string; forward?: boolean },
) => Promise<void>;

/** Attachments of known users' messages (ADR-0014 as built). Absent: they stay plain markers. */
export interface GatewayMedia {
  /**
   * The household box `userId`'s turns run in, started if needed; null without a plan. `need`:
   * `transcription` when a voice note is in the message, so a cold start picks a size for it.
   */
  box: (userId: string, need?: BoxNeed) => Promise<BoxEndpoint | null>;
  /** Mark the box used afterwards (idle stop counts from here). */
  release?: (endpoint: BoxEndpoint) => Promise<void>;
  /** Local development: explain missing transcription instead of "couldn't make it out". */
  devHints?: boolean;
}

export interface GatewayOptions {
  db: Database;
  adapter: ChannelAdapter;
  shard: number;
  codeHashKey: string;
  enqueueTurn: TurnEnqueuer;
  /** Shared with the adapter's reply-first gate. */
  recentSenders: RecentSenders;
  /** Setup script links (pre-plan-chat §3). */
  links: ScriptLinks;
  /** Base URL for page links; enables the "page" reply shortcut. */
  pageBaseUrl?: string;
  /** Does this user have an AI plan connected (own or shared)? */
  hasAiPlan?: (userId: string) => Promise<boolean>;
  /** Is this user still setting up in the portal? Then they get the fixed "finish setup" script. */
  isSettingUp?: (userId: string) => Promise<boolean>;
  /** Does this user have a connected AI plan of their own (not one shared with them)? */
  hasOwnPlan?: (userId: string) => Promise<boolean>;
  /** Portal base URL and key for "reconnect your AI plan" links; absent = the setup link. */
  connectLinks?: { baseUrl: string; key: string };
  /** Rift's own number on this shard, to recognise Rift in membership changes. */
  riftNumber: string;
  /** How often to look for outbound messages. */
  outboxPollMs?: number;
  log?: (line: string) => void;
  /** Read-receipt and "typing…" pacing; real timers and `PRESENCE_TIMING` by default. */
  presence?: PresenceOptions;
  /** Daily send cap; `DAILY_SEND_CAP` by default. */
  sendCap?: DailySendCap;
  /** `/health` counters (last inbound and outbound times). */
  stats?: GatewayStats;
  media?: GatewayMedia;
  /** Wake on the first message: starts the sender's box as a message arrives (wake.ts). */
  waker?: Pick<BoxWaker, "onMessage">;
  /**
   * Groups (ADR-0002 §7). Off (`WA_GROUPS` unset in `main.ts`): Otie leaves any group it is added
   * to, tells the person who added it in their own chat if it may, and ignores group messages.
   * On by default here, as the group flow was built and tested.
   */
  groups?: boolean;
}

/** Said privately to someone who added Otie to a group while groups are off. */
export const NO_GROUPS_REPLY = (name: string) =>
  `You added me to ${name}, but I don't work in groups yet, so I've left it. Message me here instead and I'll help.`;

/** Linking replies (ADR-0015): said once, in the sender's own chat, never to anyone else. */
export const LINK_REPLIES = {
  linked:
    "Your number is linked. I'm Otie. Go back to your browser to finish setting up, and I'll be ready here.",
  expired: 'That code has run out. Tap "New code" on the setup page and send the new message.',
  taken:
    "This number is already linked to another Otie account, so I can't link it again. Use your own number, or ask the person who linked it to unlink it first.",
  unknown:
    'That code didn\'t work. Check the code on the setup page, or tap "New code" and send the new message.',
} as const;

/** Flow E6: the question the portal queues ("Arjun tried an invite that expired. …"). */
const RENEWAL_ASK = "tried an invite that expired";

/** Flow E6: how long a re-sent invite link lasts. */
const INVITE_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * The gateway (ADR-0002 §2): the only component that touches the channel. Inbound messages are
 * stored and turned into worker turns; outbound messages leave only through the reply-first gate.
 */
export class Gateway {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private mediaSweep: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  /** Script replies per number per day, in memory only (nothing is stored about strangers). */
  private readonly scriptCount = new Map<string, { day: string; n: number }>();
  /** The UTC day an opted-out number last got the "send START" reminder, in memory only. */
  private readonly optReminded = new Map<string, string>();
  /** STOP/START/other messages from opted-out numbers already handled, for redeliveries. */
  private readonly optHandled = new Set<string>();

  /** Blue ticks and "typing…", paced per chat; replies wait only for a read still pending. */
  private readonly presence: ChatPresence;
  /** Sends per UTC day for this number (ban hygiene). */
  private readonly cap: DailySendCap;

  constructor(private readonly opts: GatewayOptions) {
    this.cap = opts.sendCap ?? new DailySendCap(opts.log);
    this.presence = new ChatPresence(opts.adapter, {
      ...(opts.log ? { log: opts.log } : {}),
      ...opts.presence,
    });
  }

  async start(): Promise<void> {
    if (this.opts.media) {
      const sweep = () =>
        void this.sweepStaleMedia().catch((e: unknown) =>
          this.opts.log?.(`media sweep: ${String(e)}`),
        );
      sweep();
      this.mediaSweep = setInterval(sweep, 60_000);
      this.mediaSweep.unref();
    }
    this.stopped = false;
    await this.opts.adapter.start((event) => this.onInbound(event));
    this.schedulePoll(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.mediaSweep) clearInterval(this.mediaSweep);
    this.presence.stop();
    await this.opts.adapter.stop();
  }

  async onInbound(event: InboundEvent): Promise<void> {
    const { db, shard } = this.opts;
    this.opts.stats?.inbound();
    // Groups off: nothing from a group is stored, read, answered or wakes a box.
    if (event.groupId && this.opts.groups === false) return;
    // First, before storing or gating anything: start the sender's box, so its cold start runs
    // alongside everything below and the turn queue. Never awaited (wake.ts).
    this.opts.waker?.onMessage(event);
    if (event.revision) return this.onRevision(event, event.revision);
    // A reaction is never a link code, an answer to "stay in the group?" or a reason to send the
    // setup script, the "page" reply or "typing…": it is only stored and, if addressed, a turn.
    const plain = !event.reaction;
    if (!event.groupId && plain) this.opts.recentSenders.add(event.from);
    if (!event.groupId && (await this.tryOptOut(event, plain))) return;
    if (!event.groupId && plain && (await this.tryLinkCode(event))) return;
    if (!event.groupId && plain && (await this.tryGroupAnswer(event))) return;
    if (!event.groupId && plain && (await this.tryInviteRenewalAnswer(event))) return;
    if (!event.groupId && plain && (await this.tryHandoverAnswer(event))) return;
    // A pasted password or code never reaches storage, a model or memory (ADR-0025).
    const scrub = scrubSecrets(event.text);
    if (scrub.hidden) event = { ...event, text: scrub.text };

    // Attachments of messages to Otie start `pending` (or `rejected` over a limit), so a turn
    // that runs meanwhile stops before this message instead of answering without it.
    const media = this.opts.media
      ? planMedia(event.media, event.addressedToRift && plain)
      : event.media;
    const recorded = await withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: event.channel,
        shard,
        sender: event.from,
        ...(event.groupId ? { groupExternalId: event.groupId } : {}),
        channelMessageId: event.messageId,
        text: event.text,
        media,
        ...(event.replyToMessageId ? { replyToChannelMessageId: event.replyToMessageId } : {}),
        forwarded: event.forwarded,
        addressedToRift: event.addressedToRift,
        ...(event.reaction ? { reaction: event.reaction.emoji } : {}),
        sentAt: event.receivedAt,
      }),
    );
    if (!recorded) return plain ? this.runScript(event, { kind: "new" }) : undefined;
    if (!recorded.isNew) return;
    const planned = this.opts.media ? (media as StoredMedia[]) : [];
    // From here on, any path that doesn't start the media step leaves nothing `pending`.
    const unplan = () =>
      planned.some((m) => m.state === "pending")
        ? withSystem(db, (tx) =>
            setMessageMedia(tx, { messageId: recorded.messageId, media: withoutPending(planned) }),
          ).then(() => undefined)
        : Promise.resolve();
    if (!event.addressedToRift || !recorded.userId) return unplan();
    if (!plain) {
      // A reaction from someone still setting up starts no turn either (in a group: unless they
      // have a plan of their own), and gets no reply. Answered, so no other turn takes it in.
      if (await this.setupBlocks(event, recorded.userId)) {
        await withSystem(db, (tx) =>
          setMessageMedia(tx, { messageId: recorded.messageId, media: [], answered: true }),
        );
        return;
      }
      return this.opts.enqueueTurn(recorded.conversationId, recorded.userId);
    }
    if (scrub.hidden) {
      if (event.groupId) return unplan(); // scrubbed; never answered in a group
      // Answered here instead of a turn: the rest of the message waits for them to resend it.
      await withSystem(db, (tx) =>
        setMessageMedia(tx, {
          messageId: recorded.messageId,
          media: withoutPending(planned),
          answered: true,
        }),
      );
      this.acknowledge(event, false);
      await this.reply(
        this.privateTo(event),
        { text: pastedSecretReply(this.portalUrl("/vault/add"), scrub.kinds) },
        `${event.messageId}:secret`,
      );
      return;
    }
    if (!event.groupId && this.opts.pageBaseUrl && /^page[.!]?$/i.test(event.text.trim())) {
      const reply = await pageForLatestUpdate(this.opts.db, recorded.userId, this.opts.pageBaseUrl);
      if (reply) {
        // Answered here, like the summary shortcuts: no later turn answers it again.
        await withSystem(db, (tx) =>
          setMessageMedia(tx, {
            messageId: recorded.messageId,
            media: withoutPending(planned),
            answered: true,
          }),
        );
        this.acknowledge(event, false);
        await this.reply(this.privateTo(event), { text: reply }, `${event.messageId}:page`);
        return;
      }
    }
    if (!event.groupId && event.media.length === 0 && summaryShortcut(event.text)) {
      const reply = await answerSummaryShortcut(
        this.opts.db,
        recorded.userId,
        event.text,
        this.portalUrl("/settings"),
      );
      if (reply) {
        // Answered here: no later turn picks the message up and answers it again with a model.
        await withSystem(db, (tx) =>
          setMessageMedia(tx, { messageId: recorded.messageId, media: [], answered: true }),
        );
        this.acknowledge(event, false);
        await this.reply(this.privateTo(event), { text: reply }, `${event.messageId}:summary`);
        return;
      }
    }
    // In a group, someone still setting up who has no plan of their own gets the same short
    // setup line, quoted, instead of a model turn on another parent's shared plan (live run 2).
    if (event.groupId && (await this.setupBlocks(event, recorded.userId))) {
      // Answered here: no other member's turn in the group picks it up later.
      await withSystem(db, (tx) =>
        setMessageMedia(tx, {
          messageId: recorded.messageId,
          media: withoutPending(planned),
          answered: true,
        }),
      );
      return this.runGroupScript(event, this.portalUrl("/signin"));
    }
    if (!event.groupId && (await this.opts.isSettingUp?.(recorded.userId))) {
      await unplan();
      return this.runScript(event, { kind: "needs_setup", resumeUrl: this.portalUrl("/signin") });
    }
    if (!event.groupId && this.opts.hasAiPlan && !(await this.opts.hasAiPlan(recorded.userId))) {
      const links = this.opts.connectLinks;
      const reconnectUrl = links
        ? connectLinkUrl(
            links.baseUrl,
            links.key,
            { userId: recorded.userId, app: "plan", conversationId: recorded.conversationId },
            Date.now(),
          )
        : undefined;
      await unplan();
      return this.runScript(event, {
        kind: "needs_ai",
        firstName: null,
        ...(reconnectUrl ? { reconnectUrl } : {}),
      });
    }
    if (this.opts.media && needsHandoff(planned)) {
      // "typing…" now; download, box hand-off and transcription run detached, so one voice note
      // never holds up the shard's inbound queue (a cold box start or a long note takes minutes).
      this.acknowledge(event, true);
      const job = { event, recorded: { ...recorded, userId: recorded.userId }, planned };
      void this.mediaStep(job, this.opts.media).catch((e: unknown) =>
        this.opts.log?.(`media: ${String(e)}`),
      );
      return;
    }
    // A forward usually comes with a note right after it: wait for it (OT-003).
    await this.opts.enqueueTurn(recorded.conversationId, recorded.userId, {
      forward: event.forwarded,
    });
    // Read, then "typing…" while the turn runs; timer-driven, never holds up the message.
    this.acknowledge(event, true);
  }

  /**
   * One message's attachments: hand-off and transcription, then the result on the message, then
   * either a fixed reply (nothing else to answer) or a turn of its own. Never silent: if anything
   * here throws, the attachment is marked failed and the turn still runs.
   */
  private async mediaStep(
    job: {
      event: InboundEvent;
      recorded: { messageId: string; conversationId: string; userId: string };
      planned: StoredMedia[];
    },
    deps: GatewayMedia,
  ): Promise<void> {
    try {
      await this.handleMedia(job, deps);
    } catch (error: unknown) {
      // Never silent: try a turn now; anything still pending is failed by the stale sweep.
      this.opts.log?.(`media: ${String(error)}`);
      const { conversationId, userId, messageId } = job.recorded;
      await this.opts
        .enqueueTurn(conversationId, userId, { key: `media:${messageId}` })
        .catch(() => {});
    }
  }

  private async handleMedia(
    job: {
      event: InboundEvent;
      recorded: { messageId: string; conversationId: string; userId: string };
      planned: StoredMedia[];
    },
    deps: GatewayMedia,
  ): Promise<void> {
    const { event, recorded, planned } = job;
    const { db } = this.opts;
    let used: BoxEndpoint | null = null;
    let outcome: MediaOutcome;
    const groupId = await this.groupOf(recorded.userId, recorded.conversationId);
    try {
      outcome = await handOff(
        {
          messageId: recorded.messageId,
          // The folder the conversation's turns run in (ADR-0016 §1a).
          folder: groupId ? `groups/${groupId}` : `members/${recorded.userId}`,
          text: event.text,
          media: planned,
          handles: event.media.map((m) => m.handle),
        },
        {
          download: (handle) => {
            const download = this.opts.adapter.downloadMedia?.bind(this.opts.adapter);
            return download ? download(handle) : Promise.reject(new Error("no media download"));
          },
          box: async () => (used = await deps.box(recorded.userId, mediaNeed(planned))),
          devHints: deps.devHints === true,
        },
      );
    } catch (error: unknown) {
      this.opts.log?.(`media: hand-off failed: ${String(error)}`);
      outcome = {
        media: planned.map((m) =>
          m.state === "pending" ? { ...m, state: "failed", reason: "failed" } : m,
        ),
        answered: false,
      };
    } finally {
      if (used) await deps.release?.(used).catch(() => undefined);
    }
    const stored = await withSystem(db, (tx) =>
      setMessageMedia(tx, {
        messageId: recorded.messageId,
        media: outcome.media,
        // A transcript can say a password out loud: scrubbed like typed text.
        ...(outcome.text === undefined ? {} : { text: scrubSecrets(outcome.text).text }),
        answered: outcome.answered,
      }),
    );
    if (!stored) return; // deleted for everyone meanwhile: nothing to answer
    if (outcome.reply) {
      // Through the outbox, so the reply is in the conversation history later turns see.
      const reply = outcome.reply;
      const scope = groupId ? { kind: "group" as const, groupId } : undefined;
      await withUser(
        db,
        recorded.userId,
        (tx) =>
          tx
            .insert(schema.outboxMessages)
            .values({
              id: uuidv7(),
              userId: recorded.userId,
              conversationId: recorded.conversationId,
              idempotencyKey: `${recorded.messageId}:media`,
              payload: { text: reply, replyTo: event.messageId },
            })
            .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey }),
        scope,
      );
      return;
    }
    await this.opts.enqueueTurn(recorded.conversationId, recorded.userId, {
      key: `media:${recorded.messageId}`,
    });
  }

  /**
   * Attachments a lost hand-off left `pending` (a restart mid-transcription) would hold up every
   * later message in that chat: fail them and give each its own turn (ADR-0014 as built).
   */
  async sweepStaleMedia(now = Date.now()): Promise<number> {
    const stale = await withSystem(this.opts.db, (tx) =>
      failStaleMedia(tx, this.opts.shard, new Date(now - MEDIA_STALE_MS)),
    );
    for (const s of stale)
      if (s.userId)
        await this.opts.enqueueTurn(s.conversationId, s.userId, { key: `media:${s.messageId}` });
    return stale.length;
  }

  /** The conversation's group (Rift's id), or null for a private chat. */
  private async groupOf(userId: string, conversationId: string): Promise<string | null> {
    const [conv] = await withUser(this.opts.db, userId, (tx) =>
      tx
        .select({ groupId: schema.conversations.groupId })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, conversationId)),
    );
    return conv?.groupId ?? null;
  }

  /**
   * Rift will answer this message: blue ticks (open mode only, the adapter decides), then, for a
   * turn, "typing…". Ignored messages are never acknowledged.
   */
  private acknowledge(event: InboundEvent, typing: boolean): void {
    const chat = event.groupId ? { groupId: event.groupId } : {};
    const target = { channel: event.channel, shard: this.opts.shard, to: event.from, ...chat };
    this.presence.acknowledge(target, event.messageId, typing);
  }

  private privateTo(event: InboundEvent): SendTarget {
    return { channel: event.channel, shard: this.opts.shard, to: event.from };
  }

  /**
   * Every send goes through here: a read receipt still pending for the chat goes out first (never
   * reply before reading), and "typing…" ends. A reaction or a failed send leaves "typing…" up,
   * so it is cleared with `paused`.
   */
  private async reply(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
    proactive = false,
  ): Promise<{ messageId: string }> {
    this.cap.check(proactive);
    const typing = await this.presence.beforeReply(target);
    try {
      const sent = await this.opts.adapter.send(target, message, idempotencyKey);
      this.opts.stats?.outbound();
      this.cap.record();
      if (typing && message.reaction) this.presence.paused(target);
      return sent;
    } catch (error: unknown) {
      if (typing) this.presence.paused(target);
      throw error;
    }
  }

  /**
   * An edit or a delete for everyone. A delete only redacts Rift's copy. An edit of a message no
   * turn has taken yet just changes its text; an edit of an answered message is stored as its own
   * message and starts a turn, so Rift can act on the correction. Never the setup script.
   */
  private async onRevision(
    event: InboundEvent,
    revision: NonNullable<InboundEvent["revision"]>,
  ): Promise<void> {
    const { db, shard } = this.opts;
    const target = {
      channel: event.channel,
      shard,
      sender: event.from,
      ...(event.groupId ? { groupExternalId: event.groupId } : {}),
      channelMessageId: revision.target,
    };
    if (revision.kind === "delete") {
      await withSystem(db, (tx) => redactInbound(tx, target));
      return;
    }
    // Opted out (OT-002): an edit in their own chat is not stored and starts no turn.
    if (!event.groupId && (await this.optedOut(event.channel, event.from))) return;
    // An edit can paste a secret too: scrubbed the same way, and that edit isn't answered.
    const scrub = scrubSecrets(event.text);
    const edit = await withSystem(db, (tx) =>
      recordEdit(tx, {
        ...target,
        editId: event.messageId,
        text: scrub.text,
        addressedToRift: event.addressedToRift,
        sentAt: event.receivedAt,
      }),
    );
    if (!edit?.userId || edit.outcome === "duplicate" || !edit.addressedToRift) return;
    if (scrub.hidden) {
      if (!event.groupId)
        await this.reply(
          this.privateTo(event),
          { text: pastedSecretReply(this.portalUrl("/vault/add"), scrub.kinds) },
          `${event.messageId}:secret`,
        );
      return;
    }
    await this.opts.enqueueTurn(edit.conversationId, edit.userId);
  }

  /** The portal's address, from the setup link ("https://app.heyotie.com/start" → "…/signin"). */
  private portalUrl(path: string): string {
    return new URL(path, this.opts.links.setupUrl).toString();
  }

  private async optedOut(channel: InboundEvent["channel"], from: string): Promise<boolean> {
    return (await withSystem(this.opts.db, (tx) => optState(tx, channel, from))) === "out";
  }

  /**
   * STOP and START (OT-002, ADR-0002 §3 as built), before anything else in a private chat. STOP
   * records the opt-out and is confirmed once. While opted out, START opts back in; anything else
   * is not stored, starts no turn and gets at most one "send START" reminder a day (a reaction:
   * nothing). A stranger's STOP gets no reply: Otie never writes to them first anyway.
   */
  private async tryOptOut(event: InboundEvent, plain: boolean): Promise<boolean> {
    const { db } = this.opts;
    // A redelivered STOP or START was handled already (it is never stored, so nothing else dedupes it).
    if (this.optHandled.has(event.messageId)) return true;
    // Only the person's own words: a forwarded "STOP" is someone else's.
    const own = plain && !event.forwarded && event.media.length === 0;
    const kind = own ? optKeyword(event.text) : null;
    const state = await withSystem(db, (tx) => optState(tx, event.channel, event.from));
    if (state === "unknown") return kind === "stop";
    if (state === "in" && kind !== "stop") {
      // A "start" while opted in is an ordinary message, but a redelivery of it after a later
      // STOP must not opt them back in.
      if (kind) this.markOptHandled(event.messageId);
      return false;
    }
    if (state !== "in" && kind === "stop")
      // Already out: a later STOP is the one in force. Keep its send time, so a START sent
      // before it and delivered late can't undo it (review bot on #78). Nothing else changes.
      await withSystem(db, (tx) =>
        setOptedOut(tx, event.channel, event.from, true, event.receivedAt),
      );
    let text: string;
    if (state === "in" || kind === "start") {
      // Marked handled only once saved: if this throws, a redelivery tries again. A START sent
      // before the STOP in force (a stale redelivery, durable check by send time) changes nothing.
      const saved = await withSystem(db, (tx) =>
        setOptedOut(tx, event.channel, event.from, state === "in", event.receivedAt),
      );
      this.markOptHandled(event.messageId);
      if (!saved) return true;
      text = state === "in" ? OPT_REPLIES.stopped : OPT_REPLIES.started;
    } else {
      this.markOptHandled(event.messageId);
      const day = event.receivedAt.toISOString().slice(0, 10);
      if (!plain || this.optReminded.get(event.from) === day) return true;
      this.optReminded.set(event.from, day);
      text = OPT_REPLIES.reminder;
    }
    // No read receipt: only this one answer goes to an opted-out number.
    const key = `${event.messageId}:opt`;
    await this.opts.recentSenders.optReply(key, () =>
      this.reply(this.privateTo(event), { text }, key),
    );
    return true;
  }

  private markOptHandled(messageId: string): void {
    this.optHandled.add(messageId);
    for (const oldest of this.optHandled) {
      if (this.optHandled.size <= 1_000) break;
      this.optHandled.delete(oldest);
    }
  }

  /**
   * Reverse OTP (ADR-0015): "Hi Otie, link my family. Code OT-K7QM-4F2X" from the user's own
   * phone. Linked, expired and taken get their own answer; a message that looks like a link
   * message but matches no code is told the code didn't work. Nothing about other people leaks.
   */
  private async tryLinkCode(event: InboundEvent): Promise<boolean> {
    let failure: "expired" | "taken" | null = null;
    for (const code of findLinkCodes(event.text)) {
      const r = await withSystem(this.opts.db, (tx) =>
        linkWhatsApp(tx, {
          codeHash: hashCode(code, this.opts.codeHashKey),
          channel: event.channel,
          externalId: event.from,
          identityId: uuidv7(),
        }),
      );
      if (r.outcome === "linked") {
        // Best guess until the browser or the person says otherwise (never overrides them).
        const zone = timeZoneForNumber(event.from);
        if (zone) await withSystem(this.opts.db, (tx) => guessTimeZone(tx, event.from, zone));
        // Their chat exists from now on: the profile scan during sign-up runs in it (ADR-0023).
        await withSystem(this.opts.db, (tx) =>
          openChat(tx, { channel: event.channel, shard: this.opts.shard, sender: event.from }),
        );
        return this.answerLink(event, "linked");
      }
      if (r.outcome !== "unknown") failure ??= r.outcome;
    }
    if (failure) return this.answerLink(event, failure);
    // "That code didn't work" only for numbers not linked yet: a linked person's message goes on
    // to Otie as usual, even if it looks like a link message.
    if (!looksLikeLinkMessage(event.text)) return false;
    const known = await withSystem(this.opts.db, (tx) =>
      resolveIdentity(tx, event.channel, event.from),
    );
    return known ? false : this.answerLink(event, "unknown");
  }

  private async answerLink(event: InboundEvent, outcome: keyof typeof LINK_REPLIES): Promise<true> {
    this.acknowledge(event, false);
    await this.reply(
      this.privateTo(event),
      { text: LINK_REPLIES[outcome] },
      `${event.messageId}:link-${outcome}`,
    );
    return true;
  }

  /**
   * Flow E6: a parent answers "Send new link" or "Not now" to "Arjun tried an invite that
   * expired". Only when this sender has an open request in a family they help run.
   */
  private async tryInviteRenewalAnswer(event: InboundEvent): Promise<boolean> {
    const text = event.text
      .trim()
      .toLowerCase()
      .replace(/[.!]+$/, "");
    // The button labels always count; "1", "yes" and the like only right after the question,
    // so a later "yes" to something else still reaches Otie.
    const yesLabel = ["send new link", "send a new link"].includes(text);
    const noLabel = text === "not now";
    const yesShort = ["1", "send", "yes"].includes(text);
    const noShort = ["2", "no"].includes(text);
    if (!yesLabel && !noLabel && !yesShort && !noShort) return false;
    const { db } = this.opts;
    const userId = await withSystem(db, (tx) => resolveIdentity(tx, event.channel, event.from));
    if (!userId) return false;
    if (!yesLabel && !noLabel) {
      const last = await lastPrivateOutbound(db, userId);
      if (!last?.includes(RENEWAL_ASK)) return false;
    }
    const yes = yesLabel || yesShort;
    const token = randomBytes(32).toString("base64url");
    const answered = await withSystem(db, (tx) =>
      answerInviteRenewal(tx, {
        userId,
        yes,
        newId: uuidv7(),
        newTokenHash: createHash("sha256").update(token).digest("hex"),
        ttlSeconds: INVITE_TTL_SECONDS,
      }),
    );
    if (!answered) return false;
    this.acknowledge(event, false);
    const answer = answered.renewed
      ? `Done. Here is ${answered.inviteeName}'s new link, valid 7 days. Forward it to them.\n${this.portalUrl(`/join/${token}`)}`
      : answered.full
        ? `Your family is full on Otie (12 people with their own chat, counting open invites), so I couldn't make ${answered.inviteeName} a new link. Remove someone or revoke an invite on Family and access, then reply "Send new link".`
        : `Okay. The old link stays blocked. You can send ${answered.inviteeName} a new one from Family and access any time.`;
    await this.reply(this.privateTo(event), { text: answer }, `${event.messageId}:invite-renewal`);
    return true;
  }

  /**
   * Family Week (ADR-0022): someone answers "Take it" or "Not now" to "Maya asks: … Can you take
   * it?". Code decides, never the model: the button labels always count; "yes", "1", "no" and "2"
   * only right after the ask, so a later "yes" to something else still reaches Otie. "ok" and 👍
   * never count. Both people are told, each in their own chat.
   */
  private async tryHandoverAnswer(event: InboundEvent): Promise<boolean> {
    const text = event.text
      .trim()
      .toLowerCase()
      .replace(/[.!]+$/, "");
    const takeLabels = { yes: ["take it", "i'll take it", "i will take it"], no: ["not now"] };
    // "I'll take it" from someone else: the owner answers "Give it" / "Keep it".
    const giveLabels = { yes: ["give it", "give it to them"], no: ["keep it"] };
    const yesShort = ["1", "yes", "yes please"].includes(text);
    const noShort = ["2", "no"].includes(text);
    const anyLabel = [takeLabels, giveLabels].some((l) => [...l.yes, ...l.no].includes(text));
    if (!anyLabel && !yesShort && !noShort) return false;
    const { db } = this.opts;
    const userId = await withSystem(db, (tx) => resolveIdentity(tx, event.channel, event.from));
    if (!userId) return false;
    const open = await withSystem(db, (tx) => openWeekHandover(tx, userId));
    if (!open) return false;
    const labels = open.take ? giveLabels : takeLabels;
    const yesLabel = labels.yes.includes(text);
    const noLabel = labels.no.includes(text);
    if (anyLabel && !yesLabel && !noLabel) return false; // the other kind of ask's button
    if (!yesLabel && !noLabel) {
      const last = await lastPrivateOutbound(db, userId);
      if (!last?.includes(open.take ? HANDOVER_TAKE_ASK : HANDOVER_ASK)) return false;
    }
    const yes = yesLabel || yesShort;
    // One wording for the chat and the portal's "Asked of you" (@rift/core).
    const words = handoverAnswerMessages(open, yes, open.timeZone);
    const told = words.told;
    const answered = await withSystem(db, (tx) =>
      answerWeekHandover(tx, {
        userId,
        handoverId: open.id,
        yes,
        outboxId: uuidv7(),
        payload: { text: told },
      }),
    );
    if (!answered) return false;
    this.acknowledge(event, false);
    // In chat, a yes also links the page.
    const reply = yes ? `${words.reply}\n${this.portalUrl("/p/week")}` : words.reply;
    await this.reply(this.privateTo(event), { text: reply }, `${event.messageId}:week-handover`);
    return true;
  }

  /**
   * Group membership (ADR-0002 §7). When someone adds Rift, the group is recorded unconfirmed and
   * the person who added it is asked privately; Rift leaves if it can't ask them (reply-first).
   */
  async onMembership(e: MembershipEvent): Promise<void> {
    const { db, adapter, riftNumber } = this.opts;
    const members = e.members.filter((m) => m !== riftNumber);
    const riftInvolved = e.participants.includes(riftNumber);
    if (riftInvolved && (e.action === "removed" || e.action === "left")) {
      await withSystem(db, (tx) => groupLeft(tx, e.groupId));
      return;
    }
    if (this.opts.groups === false) return this.leaveGroupsOff(e, riftInvolved);
    const group = await withSystem(db, (tx) =>
      syncGroup(tx, {
        externalId: e.groupId,
        name: e.groupName,
        actor: e.actor,
        members,
        at: e.at,
      }),
    );
    if (!riftInvolved || group.confirmed) return;

    const adderMessagedRift = await withSystem(db, (tx) =>
      hasMessagedRift(tx, e.channel, e.actor, false),
    );
    // An adder who sent STOP can't be asked either (OT-002): leave.
    if (!group.addedByUser || !adderMessagedRift || (await this.optedOut(e.channel, e.actor))) {
      await adapter.leaveGroup?.(e.groupId);
      await withSystem(db, (tx) => groupLeft(tx, e.groupId));
      return;
    }
    const name = e.groupName ? `"${e.groupName}"` : "a group";
    await this.reply(
      { channel: e.channel, shard: e.shard, to: e.actor },
      {
        text: `You added me to ${name}. I only stay in groups when the person who added me says yes. In the group I'll answer only when someone @mentions me, and I never share your private things there.`,
        choices: [
          { id: "yes", label: "Yes, stay" },
          { id: "no", label: "No, leave" },
        ],
      },
      `group:${group.groupId}:ask`,
    );
  }

  /**
   * Groups off: any change in a group Otie is in makes it leave. Whoever just added or created it
   * with Otie is told why in their own chat, only if they have messaged Otie (reply-first).
   */
  private async leaveGroupsOff(e: MembershipEvent, riftInvolved: boolean): Promise<void> {
    const { db, adapter } = this.opts;
    await adapter.leaveGroup?.(e.groupId);
    await withSystem(db, (tx) => groupLeft(tx, e.groupId));
    if (!riftInvolved && e.action !== "created") return;
    const told = await withSystem(db, (tx) => hasMessagedRift(tx, e.channel, e.actor, false));
    if (!told || (await this.optedOut(e.channel, e.actor))) return;
    await this.reply(
      { channel: e.channel, shard: e.shard, to: e.actor },
      { text: NO_GROUPS_REPLY(e.groupName ? `"${e.groupName}"` : "a group") },
      `group:${e.groupId}:${e.at.getTime()}:no-groups`,
    );
  }

  /** The adder's answer to "should I stay in the group?", handled here, not by the agent. */
  private async tryGroupAnswer(event: InboundEvent): Promise<boolean> {
    const text = event.text
      .trim()
      .toLowerCase()
      .replace(/[.!]+$/, "");
    const yes = ["1", "yes", "yes, stay", "stay"].includes(text);
    const no = ["2", "no", "no, leave", "leave"].includes(text);
    if (!yes && !no) return false;
    const { db, adapter } = this.opts;
    const userId = await withSystem(db, (tx) => resolveIdentity(tx, event.channel, event.from));
    if (!userId) return false;
    const pending = await withSystem(db, (tx) => pendingGroup(tx, userId));
    if (!pending) return false;
    const name = pending.name ? `"${pending.name}"` : "the group";
    const to = this.privateTo(event);
    this.acknowledge(event, false);
    if (yes && (await withSystem(db, (tx) => confirmGroup(tx, pending.groupId, userId)))) {
      await this.reply(
        to,
        { text: `Thanks! I'll help in ${name} whenever someone @mentions me.` },
        `${event.messageId}:group-yes`,
      );
    } else {
      await adapter.leaveGroup?.(pending.externalId);
      await withSystem(db, (tx) => groupLeft(tx, pending.externalId));
      await this.reply(to, { text: `Okay, I've left ${name}.` }, `${event.messageId}:group-no`);
    }
    return true;
  }

  /**
   * Someone still setting up gets no model turn: in their own chat at all, in a group unless
   * they have a connected plan of their own (not only one a parent shares).
   */
  private async setupBlocks(event: InboundEvent, userId: string): Promise<boolean> {
    if (!(await this.opts.isSettingUp?.(userId))) return false;
    return !event.groupId || !(await this.opts.hasOwnPlan?.(userId));
  }

  /**
   * In a group: only the setup script's "finish setting up" line, quoting their message, counted
   * against the same daily cap. Nothing else of the script is said in front of the family.
   */
  private async runGroupScript(event: InboundEvent, resumeUrl: string): Promise<void> {
    if (!event.groupId) return;
    const day = event.receivedAt.toISOString().slice(0, 10);
    const count = this.scriptCount.get(event.from);
    const n = count && count.day === day ? count.n : 0;
    this.scriptCount.set(event.from, { day, n: n + 1 });
    if (n >= SCRIPT_DAILY_CAP) return; // over the daily cap: ignored, so not read either
    this.acknowledge(event, false);
    await this.reply(
      { channel: event.channel, shard: this.opts.shard, to: event.groupId, groupId: event.groupId },
      { text: setupLine(resumeUrl), replyTo: event.messageId },
      `${event.messageId}:script`,
    );
  }

  /** The fixed setup script for people who haven't finished setup. Never in groups. */
  private async runScript(event: InboundEvent, state: ScriptState): Promise<void> {
    if (event.groupId) return;
    const day = event.receivedAt.toISOString().slice(0, 10);
    const count = this.scriptCount.get(event.from);
    const n = count && count.day === day ? count.n : 0;
    const reply = scriptReply(
      state,
      { text: event.text, hasMedia: event.media.length > 0 },
      this.opts.links,
      n,
    );
    this.scriptCount.set(event.from, { day, n: n + 1 });
    if (!reply) return; // over the daily cap: ignored, so not read either
    this.acknowledge(event, false);
    await this.reply(this.privateTo(event), reply, `${event.messageId}:script`);
  }

  private schedulePoll(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.drainOutbox()
        .catch((e: unknown) => this.opts.log?.(`outbox: ${String(e)}`))
        .finally(() => this.schedulePoll(this.opts.outboxPollMs ?? 200));
    }, delay);
  }

  /** Whether the adapter can send now (adapters without the method are always connected). */
  /** Sends so far this UTC day (for `/health`). */
  get sentToday(): number {
    return this.cap.sentToday;
  }

  private connected(): boolean {
    return this.opts.adapter.isConnected?.() ?? true;
  }

  /**
   * Sends queued messages, only while the adapter is connected: unpaired, reconnecting or standing
   * by, rows stay `queued`. If the connection drops mid-batch, the rest of the batch goes back to
   * `queued` too, never `failed`. A batch this process never finishes (crash, kill) is handed back
   * by the next claim after 5 minutes (OT-005, migration 0120).
   */
  async drainOutbox(): Promise<number> {
    const { db, shard } = this.opts;
    if (!this.connected()) return 0;
    const batch = await withSystem(db, (tx) => claimOutbox(tx, shard, 10));
    for (const [i, item] of batch.entries()) {
      const target: SendTarget = item.groupExternalId
        ? { channel: item.channel, shard, to: item.groupExternalId, groupId: item.groupExternalId }
        : { channel: item.channel, shard, to: item.to ?? "" };
      try {
        const { messageId } = await this.reply(
          target,
          item.payload as OutboundMessage,
          item.idempotencyKey,
          item.proactive,
        );
        await withSystem(db, (tx) =>
          finishOutbox(tx, item.id, { status: "sent", channelMessageId: messageId }),
        );
      } catch (error: unknown) {
        if (error instanceof WhatsAppNotConnected && !this.connected()) {
          for (const rest of batch.slice(i)) {
            await withSystem(db, (tx) =>
              finishOutbox(tx, rest.id, { status: "queued", error: "not_connected" }),
            );
          }
          return i;
        }
        if (error instanceof DailyCapReached) {
          await withSystem(db, (tx) =>
            finishOutbox(tx, item.id, { status: "failed", error: "daily_cap" }),
          );
          continue;
        }
        const blocked = error instanceof Error && error.name === "ReplyFirstViolation";
        await withSystem(db, (tx) =>
          finishOutbox(tx, item.id, {
            status: blocked ? "blocked" : "failed",
            error: String(error),
          }),
        );
      }
    }
    return batch.length;
  }
}

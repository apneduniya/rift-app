import {
  type ChannelAdapter,
  type InboundEvent,
  mayMessage,
  type OutboundMessage,
  type SendDecision,
  type SendTarget,
} from "@rift/channels";
import { findLinkCodes, uuidv7 } from "@rift/core";
import {
  claimOutbox,
  type Database,
  finishOutbox,
  hasMessagedRift,
  hashCode,
  recordInbound,
  redeemLinkCode,
  withSystem,
} from "@rift/db";

/**
 * Senders seen in the last few minutes, kept in memory only. Lets Rift answer someone who just
 * wrote in (a stranger's one waitlist reply) without storing anything about them.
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
}

/**
 * The reply-first gate for adapters: may Rift message this target? Only if they messaged Rift
 * (database, or just now) — never on the agent's say-so (ADR-0002 §3). Pass as `canMessage`.
 */
export function replyFirstGate(
  db: Database,
  recent: RecentSenders,
): (target: SendTarget) => Promise<SendDecision> {
  return async (target) => {
    const isGroup = Boolean(target.groupId);
    const id = target.groupId ?? target.to;
    const messaged =
      (!isGroup && recent.has(id)) ||
      (await withSystem(db, (tx) => hasMessagedRift(tx, target.channel, id, isGroup)));
    return mayMessage({ hasMessagedRift: messaged, optedOut: false });
  };
}

/** Enqueues a conversation turn on the worker (DBOS client in production). */
export type TurnEnqueuer = (conversationId: string, userId: string) => Promise<void>;

export interface GatewayOptions {
  db: Database;
  adapter: ChannelAdapter;
  shard: number;
  codeHashKey: string;
  enqueueTurn: TurnEnqueuer;
  /** Shared with the adapter's reply-first gate. */
  recentSenders: RecentSenders;
  waitlistUrl: string;
  /** How often to look for outbound messages. */
  outboxPollMs?: number;
  log?: (line: string) => void;
}

const WELCOME =
  "You're connected! I'm Rift. Ask me anything, or tell me about your week and I'll help keep track.";

/**
 * The gateway (ADR-0002 §2): the only component that touches the channel. Inbound messages are
 * stored and turned into worker turns; outbound messages leave only through the reply-first gate.
 */
export class Gateway {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private readonly strangersReplied = new Set<string>();

  constructor(private readonly opts: GatewayOptions) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.opts.adapter.start((event) => this.onInbound(event));
    this.schedulePoll(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.opts.adapter.stop();
  }

  async onInbound(event: InboundEvent): Promise<void> {
    const { db, shard } = this.opts;
    if (!event.groupId) this.opts.recentSenders.add(event.from);
    if (!event.groupId && (await this.tryLinkCode(event))) return;

    const recorded = await withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: event.channel,
        shard,
        sender: event.from,
        ...(event.groupId ? { groupExternalId: event.groupId } : {}),
        channelMessageId: event.messageId,
        text: event.text,
        media: event.media,
        ...(event.replyToMessageId ? { replyToChannelMessageId: event.replyToMessageId } : {}),
        forwarded: event.forwarded,
        addressedToRift: event.addressedToRift,
        sentAt: event.receivedAt,
      }),
    );
    if (!recorded) return this.replyToStranger(event);
    if (!recorded.isNew || !event.addressedToRift || !recorded.userId) return;
    await this.opts.enqueueTurn(recorded.conversationId, recorded.userId);
  }

  /** Reverse OTP (ADR-0015): "Hi Rift! My code is K7QM-4F2X" from the user's own phone. */
  private async tryLinkCode(event: InboundEvent): Promise<boolean> {
    for (const code of findLinkCodes(event.text)) {
      const userId = await withSystem(this.opts.db, (tx) =>
        redeemLinkCode(tx, {
          codeHash: hashCode(code, this.opts.codeHashKey),
          channel: event.channel,
          externalId: event.from,
          identityId: uuidv7(),
        }),
      );
      if (userId) {
        await this.opts.adapter.send(
          { channel: event.channel, shard: this.opts.shard, to: event.from },
          { text: WELCOME },
          `${event.messageId}:welcome`,
        );
        return true;
      }
    }
    return false;
  }

  /**
   * One waitlist reply per unknown number, then silence (chat-first-onboarding §3); never in groups.
   * The sender just wrote to us, so this reply doesn't break reply-first.
   */
  private async replyToStranger(event: InboundEvent): Promise<void> {
    if (event.groupId || this.strangersReplied.has(event.from)) return;
    this.strangersReplied.add(event.from);
    const text = `Hi! Rift is invite-only for now. Join the waitlist here: ${this.opts.waitlistUrl}`;
    await this.opts.adapter.send(
      { channel: event.channel, shard: this.opts.shard, to: event.from },
      { text },
      `${event.messageId}:waitlist`,
    );
  }

  private schedulePoll(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.drainOutbox()
        .catch((e: unknown) => this.opts.log?.(`outbox: ${String(e)}`))
        .finally(() => this.schedulePoll(this.opts.outboxPollMs ?? 500));
    }, delay);
  }

  async drainOutbox(): Promise<number> {
    const { db, shard, adapter } = this.opts;
    const batch = await withSystem(db, (tx) => claimOutbox(tx, shard, 10));
    for (const item of batch) {
      const target: SendTarget = item.groupExternalId
        ? { channel: item.channel, shard, to: item.groupExternalId, groupId: item.groupExternalId }
        : { channel: item.channel, shard, to: item.to ?? "" };
      try {
        const { messageId } = await adapter.send(
          target,
          item.payload as OutboundMessage,
          item.idempotencyKey,
        );
        await withSystem(db, (tx) =>
          finishOutbox(tx, item.id, { status: "sent", channelMessageId: messageId }),
        );
      } catch (error: unknown) {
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

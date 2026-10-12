import type { ChannelAdapter, SendTarget } from "@rift/channels";

/**
 * How Rift acknowledges a message it will answer (ADR-0002 as built): read → short pause →
 * "typing…" → reply. No source publishes a delay before the read receipt, so the two pauses are
 * chosen for feel: long enough not to look instant, short enough that a 3–5 s reply still lands
 * after them. WAHA's anti-blocking guide documents the same order (seen → typing → send) and
 * warns against fixed times, hence the jitter.
 */
export const PRESENCE_TIMING = {
  /** Message arrives → blue ticks. A person glancing at a notification. */
  readDelayMs: [800, 1_500] as const,
  /** Blue ticks → "typing…". */
  typingDelayMs: [500, 1_000] as const,
  /**
   * Re-send `composing` this often. WhatsApp clears it by itself (Meta's Cloud API documents 25 s;
   * the WhatsApp Web expiry is unpublished; an unverified Baileys doc mirror says ~10 s). OpenClaw
   * refreshes every 6 s by default; 8 s stays inside the shortest figure.
   */
  typingRefreshMs: 8_000,
  /** Give up on a turn that never replies (failed, or chose silence) and send `paused`. */
  typingMaxMs: 120_000,
};

export type PresenceTiming = typeof PRESENCE_TIMING;

export interface PresenceOptions {
  timing?: PresenceTiming;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  log?: (line: string) => void;
}

type Timer = unknown;

interface Session {
  target: SendTarget;
  /** Inbound ids not yet marked read. */
  unread: string[];
  readTimer?: Timer;
  /** The read receipt being sent right now, so a reply can wait for it. */
  reading?: Promise<void>;
  /** A turn is running: show "typing…" once the read has gone. */
  wantTyping: boolean;
  /** Start delay, then the refresh interval. */
  typingTimer?: Timer;
  maxTimer?: Timer;
  composing: boolean;
}

/** One chat's key: the group, or the person in a private chat. Same for inbound and outbox. */
export const chatKey = (target: { to: string; groupId?: string }): string =>
  target.groupId ?? target.to;

/**
 * Per-chat read receipts and "typing…" for the gateway, timer-driven so the inbound queue never
 * waits. Everything is best effort: a failed receipt or presence update is logged and dropped.
 */
export class ChatPresence {
  private readonly sessions = new Map<string, Session>();
  private readonly timing: PresenceTiming;
  private readonly random: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => Timer;
  private readonly clearTimer: (handle: Timer) => void;

  constructor(
    private readonly adapter: ChannelAdapter,
    private readonly opts: PresenceOptions = {},
  ) {
    this.timing = opts.timing ?? PRESENCE_TIMING;
    this.random = opts.random ?? Math.random;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /**
   * Rift will answer `messageId`: mark it read after a short pause and, when a turn is running
   * (`typing`), show "typing…" a little later until the reply goes out or `typingMaxMs` passes.
   */
  acknowledge(target: SendTarget, messageId: string, typing: boolean): void {
    const key = chatKey(target);
    let s = this.sessions.get(key);
    if (!s) {
      s = { target, unread: [], wantTyping: false, composing: false };
      this.sessions.set(key, s);
    }
    const session = s;
    session.unread.push(messageId);
    session.readTimer ??= this.setTimer(() => {
      session.readTimer = undefined;
      void this.read(session).then(() => this.scheduleTyping(session));
    }, this.pick(this.timing.readDelayMs));
    if (!typing) return;
    session.wantTyping = true;
    if (session.maxTimer !== undefined) this.clearTimer(session.maxTimer);
    session.maxTimer = this.setTimer(() => this.giveUp(key, session), this.timing.typingMaxMs);
  }

  /**
   * About to send to this chat: any read still pending goes out now (never reply before reading),
   * and "typing…" ends, since the reply clears it. Returns whether "typing…" was showing.
   */
  async beforeReply(target: { to: string; groupId?: string }): Promise<boolean> {
    const key = chatKey(target);
    const s = this.sessions.get(key);
    if (!s) return false;
    this.sessions.delete(key);
    this.clearTimers(s);
    s.wantTyping = false;
    await this.read(s);
    return s.composing;
  }

  /** Clears "typing…" when a reply that would have cleared it did not go out as a message. */
  paused(target: SendTarget): void {
    this.presence(target, "paused");
  }

  /** Gateway shutdown: drop every pending timer. */
  stop(): void {
    for (const s of this.sessions.values()) this.clearTimers(s);
    this.sessions.clear();
  }

  /** Sends the pending read now; resolves once it (and any read before it) has gone. */
  private read(s: Session): Promise<void> {
    if (s.readTimer !== undefined) {
      this.clearTimer(s.readTimer);
      s.readTimer = undefined;
    }
    const ids = s.unread.splice(0);
    const markRead = this.adapter.markRead?.bind(this.adapter);
    if (ids.length > 0 && markRead) {
      s.reading = (s.reading ?? Promise.resolve())
        .then(() => markRead(s.target, ids))
        .catch((e: unknown) => this.opts.log?.(`presence: read receipt failed: ${String(e)}`));
    }
    return s.reading ?? Promise.resolve();
  }

  private scheduleTyping(s: Session): void {
    if (!s.wantTyping || s.typingTimer !== undefined || s.composing) return;
    s.typingTimer = this.setTimer(() => this.compose(s), this.pick(this.timing.typingDelayMs));
  }

  private compose(s: Session): void {
    s.typingTimer = undefined;
    if (!s.wantTyping) return;
    s.composing = true;
    this.presence(s.target, "composing");
    s.typingTimer = this.setTimer(() => this.compose(s), this.timing.typingRefreshMs);
  }

  private giveUp(key: string, s: Session): void {
    s.maxTimer = undefined;
    s.wantTyping = false;
    if (s.typingTimer !== undefined) this.clearTimer(s.typingTimer);
    s.typingTimer = undefined;
    if (s.composing) this.presence(s.target, "paused");
    s.composing = false;
    if (s.unread.length === 0 && s.readTimer === undefined && this.sessions.get(key) === s) {
      this.sessions.delete(key);
    }
  }

  private presence(target: SendTarget, state: "composing" | "paused"): void {
    this.adapter
      .typing?.(target, state)
      .catch((e: unknown) => this.opts.log?.(`presence: ${state} failed: ${String(e)}`));
  }

  private clearTimers(s: Session): void {
    for (const t of [s.readTimer, s.typingTimer, s.maxTimer]) {
      if (t !== undefined) this.clearTimer(t);
    }
    s.readTimer = undefined;
    s.typingTimer = undefined;
    s.maxTimer = undefined;
  }

  private pick([min, max]: readonly [number, number]): number {
    return Math.round(min + (max - min) * this.random());
  }
}

import type { BoxNeed } from "@rift/box-manager";
import type { InboundEvent } from "@rift/channels";
import { optKeyword } from "./opt-out.js";
import { summaryShortcut } from "./summary-reply.js";

/**
 * Wake on the first message (ADR-0016 §8 "Wake on the first message", 2026-10-18). The gateway
 * starts the sender's household box the moment a message arrives, before it stores, parses or
 * gates it, so the box's cold start (≈ 7–13 s on Boat) overlaps with that work, the turn queue
 * and the worker's prompt assembly instead of following them.
 *
 * Only messages that are likely to become a box turn wake a box: a wasted wake still counts as a
 * substrate start (Boat $20 plan: 200 a day). Strangers, people without a plan and people still
 * setting up never wake one (`wake` decides that from the database); edits, deletes, reactions,
 * messages not addressed to Otie and the fixed-reply shortcuts never get that far.
 */
export interface WakeTarget {
  channel: InboundEvent["channel"];
  from: string;
}

/** A message the box will probably answer: the cheap checks, before any database work. */
export function mayNeedBox(event: InboundEvent): boolean {
  if (event.revision || event.reaction || !event.addressedToRift) return false;
  if (!event.groupId && event.media.length === 0) {
    const t = event.text.trim();
    if (/^page[.!]?$/i.test(t) || summaryShortcut(t)) return false;
    // The person's own STOP or START never wakes a box: STOP is never a turn, and an opted-out
    // person's START only gets the fixed answer (review bot on #78). From someone opted in, "start"
    // is a turn that starts its box itself (one cold start). A forwarded "stop" is someone else's
    // words, an ordinary message, so it wakes as usual.
    if (!event.forwarded && optKeyword(t)) return false;
  }
  return true;
}

/** The size hint for the wake: a voice note to transcribe sizes a cold start up. */
export function wakeNeed(event: InboundEvent): BoxNeed {
  const voice = event.media.some((m) => m.kind === "audio" || m.mimeType.startsWith("audio/"));
  return { work: voice ? "transcription" : "chat" };
}

export interface BoxWakerOptions {
  /**
   * Start the box for this sender if they are a known user with a usable plan who is not still
   * setting up; do nothing otherwise. May take as long as a cold start.
   */
  wake: (target: WakeTarget, need: BoxNeed) => Promise<void>;
  /** One wake per sender in this window: a burst of messages needs one start. */
  debounceMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export class BoxWaker {
  private readonly last = new Map<string, number>();
  private readonly debounceMs: number;
  private readonly now: () => number;

  constructor(private readonly opts: BoxWakerOptions) {
    this.debounceMs = opts.debounceMs ?? 30_000;
    this.now = opts.now ?? Date.now;
  }

  /** Fire and forget: never throws and never holds up the inbound path. */
  onMessage(event: InboundEvent): void {
    if (!mayNeedBox(event)) return;
    const key = `${event.channel}:${event.from}`;
    const now = this.now();
    const at = this.last.get(key);
    if (at !== undefined && now - at < this.debounceMs) return;
    this.last.set(key, now);
    if (this.last.size > 10_000) this.prune(now);
    let wake: Promise<void>;
    try {
      wake = this.opts.wake({ channel: event.channel, from: event.from }, wakeNeed(event));
    } catch (error: unknown) {
      wake = Promise.reject(error);
    }
    // The turn starts the box itself if this fails; only a short code is logged, never the sender.
    wake.catch((error: unknown) =>
      this.opts.log?.(`box wake: ${error instanceof Error ? error.name : "failed"}`),
    );
  }

  private prune(now: number): void {
    for (const [k, at] of this.last) if (now - at >= this.debounceMs) this.last.delete(k);
  }
}

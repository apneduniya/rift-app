import { BoundedMap } from "./bounded-map.js";
import { ReplyFirstViolation } from "./errors.js";
import type { OutboundPacer } from "./rate-limit.js";
import { renderWhatsApp } from "./render.js";
import type { SendDecision } from "./reply-first.js";
import type { OutboundMessage, SendTarget } from "./types.js";

/**
 * Reply-first gate, injected by the gateway (ADR-0002 §3). `idempotencyKey` names the message
 * being sent; presence checks have none.
 */
export type CanMessage = (target: SendTarget, idempotencyKey?: string) => Promise<SendDecision>;

export interface OutboundGateOptions {
  /** Checked before every send, and again after a pacer wait. */
  canMessage: CanMessage;
  pacer: OutboundPacer;
  /** In-flight and finished sends remembered for dedupe. */
  idempotencyEntries?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Puts rendered WhatsApp text on the wire; returns the channel's message id. */
export type WireSend = (
  target: SendTarget,
  text: string,
  message: OutboundMessage,
) => Promise<{ messageId: string }>;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The send path every WhatsApp-shaped adapter shares: in-memory idempotency (durable idempotency
 * is the outbox's job), then the reply-first gate, then pacing, then `renderWhatsApp`. Adapters
 * supply only the wire step, so the rules cannot drift between the real channel and the simulator.
 */
export class OutboundGate {
  private readonly sent: BoundedMap<string, Promise<{ messageId: string }>>;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: OutboundGateOptions) {
    this.sent = new BoundedMap(opts.idempotencyEntries ?? 1_000);
    this.sleep = opts.sleep ?? defaultSleep;
  }

  send(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
    wire: WireSend,
  ): Promise<{ messageId: string }> {
    const existing = this.sent.get(idempotencyKey);
    if (existing) return existing;
    const pending = this.deliver(target, message, idempotencyKey, wire);
    this.sent.set(idempotencyKey, pending);
    pending.catch(() => this.sent.delete(idempotencyKey));
    return pending;
  }

  private async deliver(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
    wire: WireSend,
  ): Promise<{ messageId: string }> {
    const check = async () => {
      const decision = await this.opts.canMessage(target, idempotencyKey);
      if (!decision.allowed) throw new ReplyFirstViolation(decision.reason);
    };
    await check();
    const wait = this.opts.pacer.reserve();
    if (wait > 0) {
      await this.sleep(wait);
      await check(); // things change while it waits (STOP, OT-002)
    }
    return wire(target, renderWhatsApp(message), message);
  }
}

/** How long an allowed chat stays allowed for presence without asking `canMessage` again. */
export const PRESENCE_CHECK_TTL_MS = 10 * 60_000;

/**
 * Reply-first (and, in allowlist mode, the allowlist) for read receipts and "typing…": they are
 * visible to the other side, so they follow the same rule as messages. Checked once per chat and
 * remembered for a while (the typing refresh would otherwise ask every few seconds); a refusal is
 * not remembered. Never goes through the pacer: presence is not a message.
 */
export class PresenceGate {
  private readonly allowedUntil = new BoundedMap<string, number>(1_000);

  constructor(
    private readonly canMessage: (target: SendTarget) => Promise<SendDecision>,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = PRESENCE_CHECK_TTL_MS,
  ) {}

  async allows(target: SendTarget): Promise<boolean> {
    const key = target.groupId ?? target.to;
    const until = this.allowedUntil.get(key);
    if (until !== undefined && until > this.now()) return true;
    const decision = await this.canMessage(target);
    if (decision.allowed) this.allowedUntil.set(key, this.now() + this.ttlMs);
    else this.allowedUntil.delete(key);
    return decision.allowed;
  }
}

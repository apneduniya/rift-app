import { BoundedMap } from "./bounded-map.js";
import { ReplyFirstViolation } from "./errors.js";
import type { OutboundPacer } from "./rate-limit.js";
import { renderWhatsApp } from "./render.js";
import type { SendDecision } from "./reply-first.js";
import type { OutboundMessage, SendTarget } from "./types.js";

export interface OutboundGateOptions {
  /** Reply-first gate, injected by the gateway; checked before every send (ADR-0002 §3). */
  canMessage: (target: SendTarget) => Promise<SendDecision>;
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
    const pending = this.deliver(target, message, wire);
    this.sent.set(idempotencyKey, pending);
    pending.catch(() => this.sent.delete(idempotencyKey));
    return pending;
  }

  private async deliver(
    target: SendTarget,
    message: OutboundMessage,
    wire: WireSend,
  ): Promise<{ messageId: string }> {
    const decision = await this.opts.canMessage(target);
    if (!decision.allowed) throw new ReplyFirstViolation(decision.reason);
    const wait = this.opts.pacer.reserve();
    if (wait > 0) await this.sleep(wait);
    return wire(target, renderWhatsApp(message), message);
  }
}

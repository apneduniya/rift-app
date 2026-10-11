import type { SendDecision } from "../reply-first.js";

type DeniedReason = Extract<SendDecision, { allowed: false }>["reason"];

/** Thrown when the reply-first gate refuses a send (ADR-0002 §3). Nothing was sent. */
export class ReplyFirstViolation extends Error {
  override readonly name = "ReplyFirstViolation";
  constructor(readonly reason: DeniedReason) {
    super(`Send blocked by reply-first policy: ${reason}`);
  }
}

/** Thrown when a send is attempted without a live socket, or WhatsApp returned no message. */
export class WhatsAppNotConnected extends Error {
  override readonly name = "WhatsAppNotConnected";
  constructor(message = "WhatsApp socket is not connected") {
    super(message);
  }
}

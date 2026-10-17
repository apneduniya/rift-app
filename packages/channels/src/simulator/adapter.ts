import { type BackoffOptions, backoffDelay, DEFAULT_BACKOFF } from "../backoff.js";
import { BoundedMap } from "../bounded-map.js";
import { WhatsAppNotConnected } from "../errors.js";
import { OutboundGate, PresenceGate } from "../outbound.js";
import type { OutboundPacer } from "../rate-limit.js";
import type { SendDecision } from "../reply-first.js";
import type { ChannelAdapter, InboundEvent, OutboundMessage, SendTarget } from "../types.js";
import {
  normalizeSimDelete,
  normalizeSimEdit,
  normalizeSimMessage,
  normalizeSimReaction,
} from "./normalize.js";
import {
  SIM_CLOSE,
  SIM_PROTOCOL_VERSION,
  type SimBotCommand,
  type SimBotEvent,
  type SimDeliveryStatus,
  type SimMembershipEvent,
  type SimPersonRef,
} from "./protocol.js";

export type SimulatorConnectionState =
  | { status: "connecting" | "open" | "stopped" }
  | { status: "reconnecting"; delayMs: number; code?: number }
  /** Terminal: wrong token, another bot took over, or a protocol mismatch. */
  | { status: "unauthorized" | "replaced" | "version_mismatch"; code: number };

export interface SimulatorAdapterOptions {
  /** e.g. ws://localhost:4800/bot */
  url: string;
  /** `WA_SIM_BOT_TOKEN`; never logged. */
  token: string;
  shard: number;
  /** Same reply-first gate the Baileys adapter gets (ADR-0002 §3). */
  canMessage: (target: SendTarget) => Promise<SendDecision>;
  pacer: OutboundPacer;
  onConnectionState?: (state: SimulatorConnectionState) => void;
  /** Group created / members added / removed / left, for chats Rift is in. */
  onMembership?: (event: SimMembershipEvent) => void;
  /** Delivery and read receipts for Rift's own messages. */
  onReceipt?: (receipt: { messageId: string; by: string; status: SimDeliveryStatus }) => void;
  /** Let `markRead` send blue ticks for inbound messages. Off by default, like the Baileys adapter. */
  sendReadReceipts?: boolean;
  /** An `onInbound` handler threw; the queue carries on. */
  onInboundError?: (error: unknown, messageId: string) => void;
  backoff?: BackoffOptions;
  requestTimeoutMs?: number;
  random?: () => number;
}

type Reply = Extract<SimBotEvent, { type: "ack" | "media" }>;

interface Pending {
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const TERMINAL: Record<number, "unauthorized" | "replaced" | "version_mismatch"> = {
  [SIM_CLOSE.unauthorized]: "unauthorized",
  [SIM_CLOSE.replaced]: "replaced",
  [SIM_CLOSE.badVersion]: "version_mismatch",
};

/**
 * WhatsApp channel over the local simulator (`apps/wa-sim`). Same contract and the same send
 * rules (reply-first gate, pacing, idempotency, rendering) as `BaileysAdapter`; only the wire
 * differs. Dev and test only.
 */
export class SimulatorAdapter implements ChannelAdapter {
  readonly kind = "whatsapp";
  private ws: WebSocket | undefined;
  private self: SimPersonRef | undefined;
  private stopped = true;
  private attempt = 0;
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private onInbound: ((event: InboundEvent) => Promise<void>) | undefined;
  private inbound: Promise<void> = Promise.resolve();
  private readonly pending = new Map<string, Pending>();
  private readonly media = new BoundedMap<string, string>(500);
  /** Sender or group → simulator chat id, for typing indicators. */
  private readonly chats = new BoundedMap<string, string>(1000);
  private readonly gate: OutboundGate;
  private readonly presenceGate: PresenceGate;
  private opened = Promise.withResolvers<void>();

  constructor(private readonly opts: SimulatorAdapterOptions) {
    this.gate = new OutboundGate({ canMessage: opts.canMessage, pacer: opts.pacer });
    this.presenceGate = new PresenceGate(opts.canMessage);
    this.opened.promise.catch(() => undefined);
  }

  /** Rift's account once logged in. */
  get account(): SimPersonRef | undefined {
    return this.self;
  }

  start(onInbound: (event: InboundEvent) => Promise<void>): Promise<void> {
    if (!this.stopped) throw new Error("SimulatorAdapter already started");
    this.stopped = false;
    this.onInbound = onInbound;
    this.connect();
    return Promise.resolve();
  }

  /** Resolves once logged in (tests and scripts). */
  ready(): Promise<void> {
    return this.opened.promise;
  }

  stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.self = undefined;
    const ws = this.ws;
    this.ws = undefined;
    ws?.close(1000, "stop");
    this.failPending(new WhatsAppNotConnected("Simulator adapter stopped"));
    this.emit({ status: "stopped" });
    return Promise.resolve();
  }

  isConnected(): boolean {
    return this.self !== undefined && !this.stopped;
  }

  send(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
  ): Promise<{ messageId: string }> {
    if (target.channel !== "whatsapp" || target.shard !== this.opts.shard) {
      return Promise.reject(new TypeError("SimulatorAdapter: target is for another channel/shard"));
    }
    return this.gate.send(target, message, idempotencyKey, async (t, text, m) => {
      const dest = t.groupId ? { chatId: t.groupId } : { to: t.to };
      if (m.reaction) {
        const reply = await this.request({
          type: "react",
          requestId: this.nextId(),
          ...dest,
          messageId: m.reaction.messageId,
          emoji: m.reaction.emoji,
        });
        if (reply.type !== "ack" || !reply.messageId) {
          throw new WhatsAppNotConnected("Simulator returned no reaction id");
        }
        return { messageId: reply.messageId };
      }
      const quote = m.replyTo ? { quotedId: m.replyTo } : {};
      const reply = await this.request({
        type: "send",
        requestId: this.nextId(),
        text,
        ...dest,
        ...quote,
      });
      if (reply.type !== "ack" || !reply.messageId) {
        throw new WhatsAppNotConnected("Simulator returned no message id");
      }
      return { messageId: reply.messageId };
    });
  }

  /** Downloads media referenced by an inbound `MediaRef.handle`. */
  async downloadMedia(handle: string): Promise<Buffer> {
    const mediaId = this.media.get(handle);
    if (!mediaId) throw new RangeError("Unknown or expired media handle");
    const reply = await this.request({ type: "media.get", requestId: this.nextId(), mediaId });
    if (reply.type !== "media") throw new Error("Simulator returned no media");
    return Buffer.from(reply.dataBase64, "base64");
  }

  /** Rift is never shown online unless this is called (ban-hygiene parity). */
  setPresence(state: "available" | "unavailable"): void {
    this.fire({ type: "presence", state });
  }

  async typing(target: SendTarget, state: "composing" | "paused" = "composing"): Promise<void> {
    const chatId = this.chats.get(target.groupId ?? target.to);
    if (chatId && (await this.presenceGate.allows(target))) this.sendTyping(chatId, state);
  }

  sendTyping(chatId: string, state: "composing" | "paused"): void {
    this.fire({ type: "typing", chatId, state });
  }

  /** Blue ticks, only with `sendReadReceipts`, in a chat Rift has had a message from. */
  async markRead(target: SendTarget, messageIds: string[]): Promise<void> {
    const chatId = this.chats.get(target.groupId ?? target.to);
    if (!this.opts.sendReadReceipts || !chatId || messageIds.length === 0) return;
    if (!(await this.presenceGate.allows(target))) return;
    this.fire({ type: "read", chatId, messageIds });
  }

  async leaveGroup(chatId: string): Promise<void> {
    await this.request({ type: "group.leave", requestId: this.nextId(), chatId });
  }

  private connect(): void {
    this.timer = undefined;
    this.emit({ status: "connecting" });
    const ws = new WebSocket(this.opts.url);
    this.ws = ws;
    ws.addEventListener("open", () => {
      const hello: SimBotCommand = {
        type: "hello",
        protocol: SIM_PROTOCOL_VERSION,
        token: this.opts.token,
      };
      ws.send(JSON.stringify(hello));
    });
    ws.addEventListener("message", (ev: MessageEvent) => {
      if (ws !== this.ws || typeof ev.data !== "string") return;
      let event: SimBotEvent;
      try {
        event = JSON.parse(ev.data) as SimBotEvent;
      } catch {
        return;
      }
      this.handle(event);
    });
    ws.addEventListener("close", (ev: CloseEvent) => {
      if (ws === this.ws) this.onClose(ev.code);
    });
    // "error" is always followed by "close"; nothing to do here.
    ws.addEventListener("error", () => undefined);
  }

  private handle(event: SimBotEvent): void {
    switch (event.type) {
      case "welcome":
        this.self = event.self;
        this.attempt = 0;
        this.emit({ status: "open" });
        this.opened.resolve();
        return;
      case "message":
        this.inbound = this.inbound.then(() => this.deliverInbound(event.message));
        return;
      case "reaction":
      case "edited":
      case "deleted":
        this.inbound = this.inbound.then(() => this.deliverChange(event));
        return;
      case "membership":
        this.opts.onMembership?.(event.event);
        return;
      case "receipt":
        this.opts.onReceipt?.({ messageId: event.messageId, by: event.by, status: event.status });
        return;
      case "ack":
      case "media":
        this.settle(event.requestId, event);
        return;
      case "error":
        if (event.requestId)
          this.settle(event.requestId, new Error(`${event.code}: ${event.message}`));
        return;
    }
  }

  private async deliverInbound(
    message: Extract<SimBotEvent, { type: "message" }>["message"],
  ): Promise<void> {
    const self = this.self;
    if (!self || !this.onInbound) return;
    const event = normalizeSimMessage(message, { shard: this.opts.shard, self });
    if (!event) return;
    this.chats.set(event.groupId ?? event.from, message.chatId);
    for (const [i, ref] of event.media.entries()) {
      const info = message.media[i];
      if (info) this.media.set(ref.handle, info.id);
    }
    try {
      // Read receipts are the gateway's call (`markRead`), so they follow its pacing.
      await this.onInbound(event);
    } catch (error: unknown) {
      // The gateway owns retries; one bad message must not stop the queue.
      this.opts.onInboundError?.(error, message.id);
    }
  }

  /** Reactions, edits and deletes: handed over like messages, but never ticked or cached. */
  private async deliverChange(
    event: Extract<SimBotEvent, { type: "reaction" | "edited" | "deleted" }>,
  ): Promise<void> {
    const self = this.self;
    if (!self || !this.onInbound) return;
    const ctx = { shard: this.opts.shard, self };
    const inbound =
      event.type === "reaction"
        ? normalizeSimReaction(event.reaction, ctx)
        : event.type === "edited"
          ? normalizeSimEdit(event.editId, event.message, ctx)
          : normalizeSimDelete(event.deletion, ctx);
    if (!inbound) return;
    try {
      await this.onInbound(inbound);
    } catch (error: unknown) {
      this.opts.onInboundError?.(error, inbound.messageId);
    }
  }

  private onClose(code: number): void {
    this.self = undefined;
    this.failPending(new WhatsAppNotConnected());
    if (this.stopped) return;
    const terminal = TERMINAL[code];
    if (terminal) {
      this.stopped = true;
      this.ws = undefined;
      this.emit({ status: terminal, code });
      this.opened.reject(new WhatsAppNotConnected(`Simulator closed the connection: ${terminal}`));
      return;
    }
    const delayMs = backoffDelay(
      this.attempt++,
      this.opts.backoff ?? DEFAULT_BACKOFF,
      this.opts.random,
    );
    this.emit({ status: "reconnecting", delayMs, code });
    this.opened = Promise.withResolvers<void>();
    this.opened.promise.catch(() => undefined);
    this.timer = setTimeout(() => this.connect(), delayMs);
  }

  private request(command: SimBotCommand & { requestId: string }): Promise<Reply> {
    const ws = this.ws;
    if (!ws || !this.self || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new WhatsAppNotConnected());
    }
    const { promise, resolve, reject } = Promise.withResolvers<Reply>();
    const timer = setTimeout(() => {
      this.pending.delete(command.requestId);
      reject(new WhatsAppNotConnected("Simulator request timed out"));
    }, this.opts.requestTimeoutMs ?? 10_000);
    this.pending.set(command.requestId, { resolve, reject, timer });
    ws.send(JSON.stringify(command));
    return promise;
  }

  private fire(command: SimBotCommand): void {
    const ws = this.ws;
    if (!ws || !this.self || ws.readyState !== WebSocket.OPEN) throw new WhatsAppNotConnected();
    ws.send(JSON.stringify(command));
  }

  private settle(requestId: string, outcome: Reply | Error): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    clearTimeout(p.timer);
    if (outcome instanceof Error) p.reject(outcome);
    else p.resolve(outcome);
  }

  private failPending(error: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
  }

  private nextId(): string {
    return `r${++this.seq}`;
  }

  private emit(state: SimulatorConnectionState): void {
    this.opts.onConnectionState?.(state);
  }
}

import { downloadMediaMessage, type WAMessage, type WAVersion } from "baileys";
import { e164ToJid, jidToE164 } from "../phone.js";
import type { OutboundPacer } from "../rate-limit.js";
import { renderWhatsApp } from "../render.js";
import type { SendDecision } from "../reply-first.js";
import type { ChannelAdapter, InboundEvent, OutboundMessage, SendTarget } from "../types.js";
import type { StoredAuthState } from "./auth-store.js";
import { BoundedMap } from "./bounded-map.js";
import { ReplyFirstViolation, WhatsAppNotConnected } from "./errors.js";
import { type LidResolver, normalizeWAMessage, type SelfIdentity } from "./normalize.js";
import {
  type BackoffOptions,
  backoffDelay,
  classifyClose,
  DEFAULT_BACKOFF,
  disconnectCode,
  type ILogger,
  makeBaileysSocket,
  silentLogger,
  type SocketFactory,
  type WhatsAppSocket,
} from "./socket.js";

export type WhatsAppConnectionState =
  | { status: "connecting" | "open" | "pairing_required" | "stopped" }
  | { status: "reconnecting"; delayMs: number; code?: number }
  /** Terminal: the adapter will not reconnect by itself (runbook step). */
  | { status: "logged_out" | "replaced" | "forbidden"; code?: number };

export interface BaileysAdapterOptions {
  /** Which Rift number this socket owns (ADR-0002 §4). */
  shard: number;
  authState: StoredAuthState;
  /** Reply-first gate, injected by the gateway; checked before every send (ADR-0002 §3). */
  canMessage: (target: SendTarget) => Promise<SendDecision>;
  pacer: OutboundPacer;
  /** pino-compatible; silent by default. Never log message text or phone numbers. */
  logger?: ILogger;
  /** LID → E.164. Defaults to Baileys' own LID mapping store on the live socket. */
  resolveLid?: LidResolver;
  onConnectionState?: (state: WhatsAppConnectionState) => void;
  /** Send blue ticks for inbound messages. Off by default (ban hygiene). */
  sendReadReceipts?: boolean;
  /** WhatsApp Web version, e.g. from `fetchLatestBaileysVersion()`; Baileys' bundled one if absent. */
  version?: WAVersion;
  backoff?: BackoffOptions;
  /** Test seam; defaults to a real Baileys socket. */
  makeSocket?: SocketFactory;
  random?: () => number;
}

const IDEMPOTENCY_ENTRIES = 1_000;
const MEDIA_ENTRIES = 500;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** WhatsApp channel over Baileys. One instance owns one number's socket (single-owner lease). */
export class BaileysAdapter implements ChannelAdapter {
  readonly kind = "whatsapp";
  private readonly logger: ILogger;
  private readonly makeSocket: SocketFactory;
  private sock: WhatsAppSocket | undefined;
  private open = false;
  private stopped = true;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private onInbound: ((event: InboundEvent) => Promise<void>) | undefined;
  private inbound: Promise<void> = Promise.resolve();
  private readonly sent = new BoundedMap<string, Promise<{ messageId: string }>>(
    IDEMPOTENCY_ENTRIES,
  );
  private readonly media = new BoundedMap<string, WAMessage>(MEDIA_ENTRIES);
  private pairingReady: { promise: Promise<void>; resolve: () => void } = Promise.withResolvers();

  constructor(private readonly opts: BaileysAdapterOptions) {
    this.logger = opts.logger ?? silentLogger;
    this.makeSocket = opts.makeSocket ?? makeBaileysSocket;
  }

  start(onInbound: (event: InboundEvent) => Promise<void>): Promise<void> {
    if (!this.stopped) throw new Error("BaileysAdapter already started");
    this.stopped = false;
    this.onInbound = onInbound;
    this.connect();
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.open = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const sock = this.sock;
    this.sock = undefined;
    // `end`, never `logout`: logout would unlink the Rift number's device.
    sock?.end(undefined);
    this.emit({ status: "stopped" });
    return Promise.resolve();
  }

  send(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
  ): Promise<{ messageId: string }> {
    if (target.channel !== "whatsapp" || target.shard !== this.opts.shard) {
      return Promise.reject(new TypeError("BaileysAdapter: target is for another channel/shard"));
    }
    // In-memory only: durable idempotency is the outbox's job.
    const existing = this.sent.get(idempotencyKey);
    if (existing) return existing;
    const pending = this.deliver(target, message);
    this.sent.set(idempotencyKey, pending);
    pending.catch(() => this.sent.delete(idempotencyKey));
    return pending;
  }

  /**
   * Pairing code for linking the Rift number on a headless server (no QR). Resolves once the
   * socket is ready to pair. `phoneE164` is the Rift number itself.
   */
  async requestPairingCode(phoneE164: string): Promise<string> {
    if (this.opts.authState.state.creds.registered) {
      throw new Error("This WhatsApp number is already paired; clear the auth state to re-pair");
    }
    const digits = e164ToJid(phoneE164).split("@")[0] ?? "";
    await this.pairingReady.promise;
    const sock = this.sock;
    if (!sock) throw new WhatsAppNotConnected();
    return sock.requestPairingCode(digits);
  }

  /** Downloads media referenced by an inbound `MediaRef.handle` while it is still cached. */
  async downloadMedia(handle: string): Promise<Buffer> {
    const msg = this.media.get(handle);
    if (!msg) throw new RangeError("Unknown or expired media handle");
    return downloadMediaMessage(msg, "buffer", {});
  }

  private async deliver(
    target: SendTarget,
    message: OutboundMessage,
  ): Promise<{ messageId: string }> {
    const decision = await this.opts.canMessage(target);
    if (!decision.allowed) throw new ReplyFirstViolation(decision.reason);
    const wait = this.opts.pacer.reserve();
    if (wait > 0) await sleep(wait);
    const sock = this.sock;
    if (!sock || !this.open) throw new WhatsAppNotConnected();
    const jid = target.groupId ?? (target.to.includes("@") ? target.to : e164ToJid(target.to));
    const result = await sock.sendMessage(jid, { text: renderWhatsApp(message) });
    const messageId = result?.key.id;
    if (!messageId) throw new WhatsAppNotConnected("WhatsApp returned no message id");
    return { messageId };
  }

  private connect(): void {
    this.timer = undefined;
    this.emit({ status: "connecting" });
    const init = { auth: this.opts.authState.state, logger: this.logger };
    const sock = this.makeSocket(
      this.opts.version ? { ...init, version: this.opts.version } : init,
    );
    this.sock = sock;
    sock.ev.on("creds.update", () => {
      this.opts.authState.saveCreds().catch((error: unknown) => {
        this.logger.error({ err: error }, "whatsapp: failed to persist creds");
      });
    });
    sock.ev.on("connection.update", (update) => {
      if (sock !== this.sock) return; // stale socket from before a reconnect
      if (update.qr !== undefined && !this.opts.authState.state.creds.registered) {
        this.emit({ status: "pairing_required" });
        this.pairingReady.resolve();
      }
      if (update.connection === "open") {
        this.open = true;
        this.attempt = 0;
        this.emit({ status: "open" });
      } else if (update.connection === "close") {
        this.onClose(disconnectCode(update.lastDisconnect?.error));
      }
    });
    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (sock !== this.sock || type !== "notify") return; // "append" = history / own devices
      this.inbound = this.inbound.then(() => this.handleInbound(sock, messages));
    });
  }

  private onClose(code: number | undefined): void {
    this.open = false;
    if (this.stopped) return;
    const action = classifyClose(code);
    const withCode = code === undefined ? {} : { code };
    if (action === "logged_out" || action === "replaced" || action === "forbidden") {
      this.logger.warn({ code, action }, "whatsapp: connection closed for good");
      this.sock = undefined;
      this.stopped = true;
      this.emit({ status: action, ...withCode });
      return;
    }
    const delayMs =
      action === "restart"
        ? 0
        : backoffDelay(this.attempt++, this.opts.backoff ?? DEFAULT_BACKOFF, this.opts.random);
    this.logger.info({ code, delayMs }, "whatsapp: reconnecting");
    this.emit({ status: "reconnecting", delayMs, ...withCode });
    this.pairingReady = Promise.withResolvers();
    this.timer = setTimeout(() => this.connect(), delayMs);
  }

  private async handleInbound(sock: WhatsAppSocket, messages: WAMessage[]): Promise<void> {
    const self: SelfIdentity = {};
    if (sock.user?.id) self.pn = sock.user.id;
    if (sock.user?.lid) self.lid = sock.user.lid;
    const resolveLid = this.opts.resolveLid ?? (async (lid: string) => this.lookupLid(sock, lid));
    for (const msg of messages) {
      try {
        const event = await normalizeWAMessage(msg, { shard: this.opts.shard, self, resolveLid });
        if (!event || !this.onInbound) continue;
        for (const m of event.media) this.media.set(m.handle, msg);
        await this.onInbound(event);
        if (this.opts.sendReadReceipts) await sock.readMessages([msg.key]);
      } catch (error: unknown) {
        this.logger.error({ err: error }, "whatsapp: inbound message failed");
      }
    }
  }

  private async lookupLid(sock: WhatsAppSocket, lid: string): Promise<string | null> {
    const pn = await sock.signalRepository?.lidMapping.getPNForLID(lid);
    return pn ? jidToE164(pn) : null;
  }

  private emit(state: WhatsAppConnectionState): void {
    this.opts.onConnectionState?.(state);
  }
}

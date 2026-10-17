import {
  downloadMediaMessage,
  isJidGroup,
  type WAMessage,
  type WAMessageKey,
  type WAVersion,
} from "baileys";
import { e164ToJid, jidToE164 } from "../phone.js";
import { BoundedMap } from "../bounded-map.js";
import { WhatsAppNotConnected } from "../errors.js";
import { OutboundGate, PresenceGate } from "../outbound.js";
import type { OutboundPacer } from "../rate-limit.js";
import type { SendDecision } from "../reply-first.js";
import type {
  ChannelAdapter,
  InboundEvent,
  MembershipEvent,
  OutboundMessage,
  SendTarget,
} from "../types.js";
import { isPaired, type StoredAuthState } from "./auth-store.js";
import {
  type DropReason,
  type InboundPolicy,
  OPEN_POLICY,
  postFilter,
  preFilter,
} from "./inbound-filter.js";
import { fromGroupCreate, fromParticipantsUpdate, type MembershipContext } from "./membership.js";
import { isRevoke, type LidResolver, normalizeWAMessage, type SelfIdentity } from "./normalize.js";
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
  /**
   * Who may reach Rift (allowlist mode for a personal test number). Dropped messages are not
   * normalised further, cached, handed to `onInbound` or acknowledged. Open by default.
   */
  inboundPolicy?: InboundPolicy;
  /** Called with the reason only (never the sender or text) for every dropped inbound message. */
  onInboundDropped?: (reason: DropReason) => void;
  /**
   * Pairing QR payload, while the number is not paired. Secret while valid: render it for the
   * person pairing, never log it.
   */
  onQr?: (qr: string) => void;
  /**
   * Group membership changes (Rift added, removed, someone joined or left). In allowlist mode only
   * for allowlisted groups. Absent = membership is not reported.
   */
  onMembership?: (event: MembershipEvent) => void;
  /** Let `markRead` send blue ticks for inbound messages. Off by default (ban hygiene). */
  sendReadReceipts?: boolean;
  /** WhatsApp Web version, e.g. from `fetchLatestBaileysVersion()`; Baileys' bundled one if absent. */
  version?: WAVersion;
  backoff?: BackoffOptions;
  /** Test seam; defaults to a real Baileys socket. */
  makeSocket?: SocketFactory;
  random?: () => number;
  /** Test seam for the connect time that older messages are compared with. */
  now?: () => number;
}

const MEDIA_ENTRIES = 500;
/**
 * The backoff attempt counter is reset only after a connection has stayed open this long. A link
 * that opens and then drops again (408/428) keeps backing off instead of retrying every second.
 */
export const STABLE_CONNECTION_MS = 60_000;
const RECENT_ENTRIES = 1_000;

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
  /** Resets `attempt` once the connection has been open for `STABLE_CONNECTION_MS`. */
  private stableTimer: ReturnType<typeof setTimeout> | undefined;
  private onInbound: ((event: InboundEvent) => Promise<void>) | undefined;
  private inbound: Promise<void> = Promise.resolve();
  private readonly gate: OutboundGate;
  private readonly presenceGate: PresenceGate;
  private readonly media = new BoundedMap<string, WAMessage>(MEDIA_ENTRIES);
  /** Recently handled inbound messages by id, so a reply can quote them (a quote needs the original). */
  private readonly recent = new BoundedMap<string, WAMessage>(RECENT_ENTRIES);
  private pairingReady: { promise: Promise<void>; resolve: () => void } = Promise.withResolvers();
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly opts: BaileysAdapterOptions) {
    this.logger = opts.logger ?? silentLogger;
    this.makeSocket = opts.makeSocket ?? makeBaileysSocket;
    this.gate = new OutboundGate({ canMessage: opts.canMessage, pacer: opts.pacer });
    this.presenceGate = new PresenceGate(opts.canMessage);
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
    this.clearStable();
    const sock = this.sock;
    this.sock = undefined;
    // `end`, never `logout`: logout would unlink the Rift number's device.
    sock?.end(undefined);
    this.emit({ status: "stopped" });
    return Promise.resolve();
  }

  isConnected(): boolean {
    return this.open && !this.stopped;
  }

  send(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
  ): Promise<{ messageId: string }> {
    if (target.channel !== "whatsapp" || target.shard !== this.opts.shard) {
      return Promise.reject(new TypeError("BaileysAdapter: target is for another channel/shard"));
    }
    return this.gate.send(target, message, idempotencyKey, (t, text, m) =>
      m.reaction ? this.wireReact(t, m.reaction) : this.wireSend(t, text, m.replyTo),
    );
  }

  /**
   * Pairing code for linking the Rift number on a headless server (no QR). Resolves once the
   * socket is ready to pair. `phoneE164` is the Rift number itself.
   */
  async requestPairingCode(phoneE164: string): Promise<string> {
    if (isPaired(this.opts.authState.state.creds)) {
      throw new Error("This WhatsApp number is already paired; clear the auth state to re-pair");
    }
    const digits = e164ToJid(phoneE164).split("@")[0] ?? "";
    await this.pairingReady.promise;
    const sock = this.sock;
    if (!sock) throw new WhatsAppNotConnected();
    return sock.requestPairingCode(digits);
  }

  /** Waits for queued creds writes, then writes the current creds once more. */
  async flushCreds(): Promise<void> {
    await this.saving;
    await this.opts.authState.saveCreds();
  }

  /**
   * Unlinks this device from the WhatsApp account (it disappears from Linked devices) and stops.
   * The caller clears the stored auth state afterwards.
   */
  async logout(): Promise<void> {
    const sock = this.sock;
    if (!sock || !this.open) throw new WhatsAppNotConnected();
    this.stopped = true;
    this.open = false;
    if (this.timer) clearTimeout(this.timer);
    this.clearStable();
    this.sock = undefined;
    await sock.logout();
    this.emit({ status: "stopped" });
  }

  /** Downloads media referenced by an inbound `MediaRef.handle` while it is still cached. */
  async downloadMedia(handle: string): Promise<Buffer> {
    const msg = this.media.get(handle);
    if (!msg) throw new RangeError("Unknown or expired media handle");
    return downloadMediaMessage(msg, "buffer", {});
  }

  /** Leaves a WhatsApp group (Rift was not confirmed there, or was asked to leave). */
  async leaveGroup(groupId: string): Promise<void> {
    const sock = this.sock;
    if (!sock || !this.open) throw new WhatsAppNotConnected();
    await sock.groupLeave(groupId);
  }

  /**
   * "typing…" in a chat Rift is answering. WhatsApp clears it when the reply arrives, or by itself
   * after a while; `paused` clears it when no reply is coming.
   */
  async typing(target: SendTarget, state: "composing" | "paused" = "composing"): Promise<void> {
    const sock = this.sock;
    if (!sock || !this.open || !(await this.mayShowPresence(target))) return;
    await sock.sendPresenceUpdate(state, this.jidOf(target));
  }

  /**
   * Blue ticks, only with `sendReadReceipts`. The key comes from the recent-message cache (it has
   * the group participant and the chat's real jid). For a private chat it is rebuilt if the message
   * has left the cache; an uncached group message is skipped.
   */
  async markRead(target: SendTarget, messageIds: string[]): Promise<void> {
    const sock = this.sock;
    if (!this.opts.sendReadReceipts || !sock || !this.open) return;
    if (!(await this.mayShowPresence(target))) return;
    const jid = this.jidOf(target);
    const keys: WAMessageKey[] = [];
    for (const id of messageIds) {
      const cached = this.recent.get(id)?.key;
      if (cached) keys.push(cached);
      else if (!isJidGroup(jid)) keys.push({ remoteJid: jid, id, fromMe: false });
    }
    if (keys.length > 0) await sock.readMessages(keys);
  }

  /** Read receipts and "typing…" only where Rift may message (reply-first, allowlist). */
  private async mayShowPresence(target: SendTarget): Promise<boolean> {
    if (await this.presenceGate.allows(target)) return true;
    this.logger.warn({}, "whatsapp: presence skipped, Rift may not message this chat");
    return false;
  }

  private async wireSend(
    target: SendTarget,
    text: string,
    replyTo: string | undefined,
  ): Promise<{ messageId: string }> {
    const sock = this.sock;
    if (!sock || !this.open) throw new WhatsAppNotConnected();
    const jid = this.jidOf(target);
    const quoted = replyTo ? this.recent.get(replyTo) : undefined;
    const result = await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
    const messageId = result?.key.id;
    if (!messageId) throw new WhatsAppNotConnected("WhatsApp returned no message id");
    return { messageId };
  }

  /**
   * Reacts to a message. WhatsApp needs the reacted message's full key: from the cache of recent
   * inbound messages, or rebuilt for a private chat (the reacted message is then the person's own).
   * In a group the author is unknown once the message has left the cache, so nothing is sent.
   */
  private async wireReact(
    target: SendTarget,
    reaction: { emoji: string; messageId: string },
  ): Promise<{ messageId: string }> {
    const sock = this.sock;
    if (!sock || !this.open) throw new WhatsAppNotConnected();
    const jid = this.jidOf(target);
    const cached = this.recent.get(reaction.messageId)?.key;
    let key: WAMessageKey | undefined = cached;
    if (!key && !isJidGroup(jid)) key = { remoteJid: jid, id: reaction.messageId, fromMe: false };
    if (!key) {
      this.logger.warn({}, "whatsapp: reaction skipped, reacted group message no longer cached");
      throw new Error("The reacted group message is no longer cached");
    }
    const result = await sock.sendMessage(jid, { react: { text: reaction.emoji, key } });
    const messageId = result?.key.id;
    if (!messageId) throw new WhatsAppNotConnected("WhatsApp returned no message id");
    return { messageId };
  }

  private jidOf(target: SendTarget): string {
    return target.groupId ?? (target.to.includes("@") ? target.to : e164ToJid(target.to));
  }

  private connect(): void {
    this.timer = undefined;
    this.emit({ status: "connecting" });
    const init = { auth: this.opts.authState.state, logger: this.logger };
    const sock = this.makeSocket(
      this.opts.version ? { ...init, version: this.opts.version } : init,
    );
    this.sock = sock;
    // Anything older than this socket is history or offline backlog (seconds, like WhatsApp's).
    const notBefore = Math.floor((this.opts.now ?? Date.now)() / 1000);
    sock.ev.on("creds.update", () => {
      this.saving = this.saving
        .then(() => this.opts.authState.saveCreds())
        .catch((error: unknown) => {
          this.logger.error({ err: error }, "whatsapp: failed to persist creds");
        });
    });
    sock.ev.on("connection.update", (update) => {
      if (sock !== this.sock) return; // stale socket from before a reconnect
      if (update.qr !== undefined && !isPaired(this.opts.authState.state.creds)) {
        this.emit({ status: "pairing_required" });
        this.pairingReady.resolve();
        this.opts.onQr?.(update.qr);
      }
      if (update.connection === "open") {
        this.open = true;
        this.clearStable();
        this.stableTimer = setTimeout(() => {
          this.stableTimer = undefined;
          this.attempt = 0;
        }, STABLE_CONNECTION_MS);
        this.emit({ status: "open" });
      } else if (update.connection === "close") {
        this.onClose(disconnectCode(update.lastDisconnect?.error));
      }
    });
    if (this.opts.onMembership) this.wireMembership(sock, this.opts.onMembership);
    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (sock !== this.sock) return;
      // "append" = history / own devices / offline backlog: only deletes, so Rift's copy is wiped.
      const batch = type === "notify" ? messages : messages.filter(isRevoke);
      if (batch.length === 0) return;
      this.inbound = this.inbound.then(() => this.handleInbound(sock, batch, notBefore));
    });
  }

  private onClose(code: number | undefined): void {
    this.open = false;
    this.clearStable();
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

  private async handleInbound(
    sock: WhatsAppSocket,
    messages: WAMessage[],
    notBefore: number,
  ): Promise<void> {
    const policy = this.opts.inboundPolicy ?? OPEN_POLICY;
    const self: SelfIdentity = {};
    if (sock.user?.id) self.pn = sock.user.id;
    if (sock.user?.lid) self.lid = sock.user.lid;
    const resolveLid = this.opts.resolveLid ?? (async (lid: string) => this.lookupLid(sock, lid));
    for (const msg of messages) {
      try {
        // Filter before anything else: a dropped message is never cached, stored or acknowledged.
        const early = preFilter(msg, notBefore, policy);
        // A delete is honoured however late it arrives (privacy); it never starts a turn.
        if (early && !(early === "stale" && isRevoke(msg))) {
          this.opts.onInboundDropped?.(early);
          continue;
        }
        const event = await normalizeWAMessage(msg, { shard: this.opts.shard, self, resolveLid });
        if (!event || !this.onInbound) continue;
        const late = postFilter(event, policy);
        if (late) {
          this.opts.onInboundDropped?.(late);
          continue;
        }
        // Reactions, edits and deletes are not messages: nothing to quote, download or tick.
        const plain = !event.reaction && !event.revision;
        if (plain) {
          for (const m of event.media) this.media.set(m.handle, msg);
          this.recent.set(event.messageId, msg);
        }
        // Read receipts are the gateway's call (`markRead`), so they follow its pacing.
        await this.onInbound(event);
      } catch (error: unknown) {
        this.logger.error({ err: error }, "whatsapp: inbound message failed");
      }
    }
  }

  private wireMembership(sock: WhatsAppSocket, report: (event: MembershipEvent) => void): void {
    const policy = this.opts.inboundPolicy ?? OPEN_POLICY;
    const allowed = (groupId: string) =>
      !policy.allowedSenders || policy.allowedGroups.has(groupId);
    const ctx = (): MembershipContext => {
      const self: SelfIdentity = {};
      if (sock.user?.id) self.pn = sock.user.id;
      if (sock.user?.lid) self.lid = sock.user.lid;
      return {
        shard: this.opts.shard,
        self,
        resolveLid: this.opts.resolveLid ?? (async (lid: string) => this.lookupLid(sock, lid)),
        groupMetadata: (id) => sock.groupMetadata(id),
        now: () => new Date((this.opts.now ?? Date.now)()),
      };
    };
    const handle = (work: () => Promise<MembershipEvent | null>) => {
      this.inbound = this.inbound.then(async () => {
        try {
          const event = await work();
          if (event) report(event);
        } catch (error: unknown) {
          this.logger.error({ err: error }, "whatsapp: membership event failed");
        }
      });
    };
    sock.ev.on("groups.upsert", (groups) => {
      if (sock !== this.sock) return;
      for (const g of groups) if (allowed(g.id)) handle(() => fromGroupCreate(g, ctx()));
    });
    sock.ev.on("group-participants.update", (update) => {
      if (sock !== this.sock || !allowed(update.id)) return;
      handle(() => fromParticipantsUpdate(update, ctx()));
    });
  }

  private async lookupLid(sock: WhatsAppSocket, lid: string): Promise<string | null> {
    const pn = await sock.signalRepository?.lidMapping.getPNForLID(lid);
    return pn ? jidToE164(pn) : null;
  }

  private clearStable(): void {
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = undefined;
  }

  private emit(state: WhatsAppConnectionState): void {
    this.opts.onConnectionState?.(state);
  }
}

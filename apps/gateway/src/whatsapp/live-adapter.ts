import {
  BaileysAdapter,
  type BaileysAdapterOptions,
  type ChannelAdapter,
  createAuthState,
  type InboundEvent,
  type InboundPolicy,
  isPaired,
  type MembershipEvent,
  type OutboundMessage,
  type OutboundPacer,
  type SendDecision,
  type SendTarget,
  WhatsAppNotConnected,
  type WhatsAppConnectionState,
  type WhatsAppLogger,
} from "@rift/channels";
import type { PgAuthStore } from "./auth-store.js";

/** Set by `wa:pair` while it holds the socket; the gateway waits until it is gone. */
export const PAIRING_LOCK_KEY = "lock/pairing";
/** A pairing lock older than this is from a crashed `wa:pair` and is ignored. */
const PAIRING_LOCK_TTL_MS = 10 * 60_000;

export const PAIR_HINT =
  "run `pnpm --filter @rift/gateway wa:pair -- --qr` (or `-- --code +<number>`)";

/**
 * Baileys' own logs can carry phone numbers and JIDs in their objects, so only the message text of
 * warnings and errors is passed on. Never creds, keys or message bodies.
 */
export function quietBaileysLogger(log: (line: string) => void): WhatsAppLogger {
  const say = (level: string) => (obj: unknown, msg?: string) => {
    const text = msg ?? (typeof obj === "string" ? obj : "");
    if (text) log(`baileys ${level}: ${text}`);
  };
  const logger: WhatsAppLogger = {
    level: "warn",
    child: () => logger,
    trace: () => undefined,
    debug: () => undefined,
    info: () => undefined,
    warn: say("warn"),
    error: say("error"),
  };
  return logger;
}

export interface LiveWhatsAppOptions {
  shard: number;
  store: PgAuthStore;
  policy: InboundPolicy;
  canMessage: (target: SendTarget) => Promise<SendDecision>;
  pacer: OutboundPacer;
  log: (line: string) => void;
  /** Group membership changes, for the gateway's group flow (ADR-0002 §7). */
  onMembership?: (event: MembershipEvent) => void;
  /** Blue ticks on messages Rift handles: on for a dedicated Rift number (WA_OPEN=1). */
  sendReadReceipts?: boolean;
  /** How often to look for a pairing while unpaired. */
  pollMs?: number;
  /** Test seam. */
  makeAdapter?: (opts: BaileysAdapterOptions) => ChannelAdapter;
}

/**
 * Real WhatsApp for the gateway. Never pairs by itself: until `wa:pair` has stored a finished
 * pairing it opens no socket and only checks the store, so it cannot overwrite the CLI's creds or
 * show a QR of its own. Once paired it runs the Baileys adapter with the inbound policy.
 */
export class LiveWhatsAppAdapter implements ChannelAdapter {
  readonly kind = "whatsapp";
  private inner: ChannelAdapter | undefined;
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waitingLogged = false;

  constructor(private readonly opts: LiveWhatsAppOptions) {}

  async start(onInbound: (event: InboundEvent) => Promise<void>): Promise<void> {
    this.stopped = false;
    await this.tryStart(onInbound);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const inner = this.inner;
    this.inner = undefined;
    if (inner instanceof BaileysAdapter) await inner.flushCreds();
    await inner?.stop();
  }

  send(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
  ): Promise<{ messageId: string }> {
    if (!this.inner) return Promise.reject(new WhatsAppNotConnected("WhatsApp is not paired yet"));
    return this.inner.send(target, message, idempotencyKey);
  }

  async leaveGroup(groupId: string): Promise<void> {
    if (!this.inner) throw new WhatsAppNotConnected("WhatsApp is not paired yet");
    await this.inner.leaveGroup?.(groupId);
  }

  async typing(target: SendTarget, state?: "composing" | "paused"): Promise<void> {
    await this.inner?.typing?.(target, state);
  }

  async markRead(target: SendTarget, messageIds: string[]): Promise<void> {
    await this.inner?.markRead?.(target, messageIds);
  }

  private async tryStart(onInbound: (event: InboundEvent) => Promise<void>): Promise<void> {
    if (this.stopped) return;
    const { store, log } = this.opts;
    const lock = await store.get(PAIRING_LOCK_KEY);
    const pairing = lock !== null && Date.now() - Number(lock) < PAIRING_LOCK_TTL_MS;
    const authState = pairing ? undefined : await createAuthState(store);
    if (!authState || !isPaired(authState.state.creds)) {
      if (!this.waitingLogged) {
        log(
          pairing
            ? "whatsapp: pairing in progress; waiting for wa:pair to finish"
            : `whatsapp: not paired yet; ${PAIR_HINT}. Waiting.`,
        );
        this.waitingLogged = true;
      }
      this.schedule(onInbound);
      return;
    }
    const options: BaileysAdapterOptions = {
      shard: this.opts.shard,
      authState,
      canMessage: this.opts.canMessage,
      pacer: this.opts.pacer,
      logger: quietBaileysLogger(log),
      inboundPolicy: this.opts.policy,
      onInboundDropped: (reason) => log(`whatsapp: inbound dropped (${reason})`),
      onConnectionState: (s) => this.onState(s),
      ...(this.opts.onMembership ? { onMembership: this.opts.onMembership } : {}),
      ...(this.opts.sendReadReceipts ? { sendReadReceipts: true } : {}),
    };
    this.inner = (this.opts.makeAdapter ?? ((o) => new BaileysAdapter(o)))(options);
    await this.inner.start(onInbound);
  }

  /** Looks again later; a failed look (database hiccup) is logged and retried, never fatal. */
  private schedule(onInbound: (event: InboundEvent) => Promise<void>): void {
    this.timer = setTimeout(() => {
      this.tryStart(onInbound).catch((e: unknown) => {
        this.opts.log(`whatsapp: checking for a pairing failed: ${String(e)}`);
        if (!this.stopped && !this.inner) this.schedule(onInbound);
      });
    }, this.opts.pollMs ?? 5_000);
  }

  private onState(s: WhatsAppConnectionState): void {
    const { log } = this.opts;
    if (s.status === "reconnecting") {
      log(`whatsapp: reconnecting in ${s.delayMs} ms (code ${s.code ?? "none"})`);
    } else if (s.status === "logged_out") {
      log(
        "whatsapp: LOGGED OUT: the device was unlinked on the phone. Re-pairing is needed: stop the " +
          `gateway, run \`pnpm --filter @rift/gateway wa:unpair\`, then ${PAIR_HINT}, then start it again.`,
      );
    } else if (s.status === "replaced") {
      log("whatsapp: another session took over this number (connection replaced); stopped");
    } else if (s.status === "forbidden") {
      log("whatsapp: WhatsApp refused the connection (403, possibly restricted); stopped");
    } else {
      log(`whatsapp: ${s.status}`);
    }
  }
}

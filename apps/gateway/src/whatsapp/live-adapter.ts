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
} from "@rift/channels";
import type { PgAuthStore } from "./auth-store.js";
import type { GatewayStats } from "../health.js";
import { type HaltRecord, type HaltStatus, haltMessage, readHalt, writeHalt } from "./halt.js";
import type { Lease } from "./lease.js";
import { quietBaileysLogger } from "./logging.js";

export const PAIR_HINT =
  "run `pnpm --filter @rift/gateway wa:pair -- --qr` (or `-- --code +<number>`)";

export interface LiveWhatsAppOptions {
  shard: number;
  store: PgAuthStore;
  /** Single owner per number (ADR-0002 §2): no socket and no auth writes without it. */
  lease: Lease;
  /**
   * The lease was lost while connected. The socket is already closed and the store fenced, and
   * creds were not flushed; the process should exit non-zero now.
   */
  onLeaseLost: () => void;
  policy: InboundPolicy;
  canMessage: (target: SendTarget) => Promise<SendDecision>;
  pacer: OutboundPacer;
  log: (line: string) => void;
  /** Group membership changes, for the gateway's group flow (ADR-0002 §7). */
  onMembership?: (event: MembershipEvent) => void;
  /** Blue ticks on messages Rift handles: on for a dedicated Rift number (WA_OPEN=1). */
  sendReadReceipts?: boolean;
  /** `/health` counters: reconnects, decrypt and transaction failures. */
  stats?: GatewayStats;
  /** How often to look for a pairing, or for the lease, while waiting. */
  pollMs?: number;
  /** Test seam. */
  makeAdapter?: (opts: BaileysAdapterOptions) => ChannelAdapter;
}

type Waiting = "unpaired" | "lease" | "halted";

/**
 * Real WhatsApp for the gateway. Never pairs by itself: until `wa:pair` has stored a finished
 * pairing it opens no socket and only checks the store. Once paired it takes the shard's lease
 * (waiting while `wa:pair` or another gateway holds it), reads the creds again under the lease,
 * and runs the Baileys adapter with the inbound policy. After 401/403/440 it stores a halt marker,
 * gives the lease back and connects again only once `wa:resume`, `wa:pair` or `wa:unpair` cleared it.
 */
export class LiveWhatsAppAdapter implements ChannelAdapter {
  readonly kind = "whatsapp";
  private inner: ChannelAdapter | undefined;
  private stopped = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiting: Waiting | undefined;
  private paired = false;
  private halted = false;
  private unsavedHalt: HaltRecord | undefined;
  private onInbound: ((event: InboundEvent) => Promise<void>) | undefined;

  constructor(private readonly opts: LiveWhatsAppOptions) {
    opts.lease.onLost(() => this.leaseLost());
  }

  /** For `/health`: booleans only. */
  status(): { connected: boolean; paired: boolean; leaseHeld: boolean; halted: boolean } {
    return {
      connected: this.isConnected(),
      paired: this.paired,
      leaseHeld: this.opts.lease.held,
      halted: this.halted,
    };
  }

  async start(onInbound: (event: InboundEvent) => Promise<void>): Promise<void> {
    this.stopped = false;
    this.onInbound = onInbound;
    await this.tryStart(onInbound);
  }

  /** Clean stop: close the socket, write the creds once more, then give up the lease. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const inner = this.inner;
    this.inner = undefined;
    if (inner instanceof BaileysAdapter && this.opts.lease.held) await inner.flushCreds();
    await inner?.stop();
    // Also closes a standby's idle lock connection.
    await this.opts.lease.release();
  }

  isConnected(): boolean {
    return this.inner?.isConnected?.() ?? false;
  }

  send(
    target: SendTarget,
    message: OutboundMessage,
    idempotencyKey: string,
  ): Promise<{ messageId: string }> {
    if (!this.inner) return Promise.reject(new WhatsAppNotConnected("WhatsApp is not connected"));
    return this.inner.send(target, message, idempotencyKey);
  }

  async downloadMedia(handle: string): Promise<Buffer> {
    if (!this.inner?.downloadMedia) throw new WhatsAppNotConnected("WhatsApp is not connected");
    return this.inner.downloadMedia(handle);
  }

  async leaveGroup(groupId: string): Promise<void> {
    if (!this.inner) throw new WhatsAppNotConnected("WhatsApp is not connected");
    await this.inner.leaveGroup?.(groupId);
  }

  async typing(target: SendTarget, state?: "composing" | "paused"): Promise<void> {
    await this.inner?.typing?.(target, state);
  }

  async markRead(target: SendTarget, messageIds: string[]): Promise<void> {
    await this.inner?.markRead?.(target, messageIds);
  }

  /** Order matters: paired check, then the lease, then the creds read again under the lease. */
  private async tryStart(onInbound: (event: InboundEvent) => Promise<void>): Promise<void> {
    if (this.stopped) return;
    const { store, lease } = this.opts;
    const halt = (await readHalt(store)) ?? this.unsavedHalt ?? null;
    this.halted = halt !== null;
    if (halt) return this.wait("halted", onInbound, haltMessage(halt));
    this.paired = isPaired((await createAuthState(store)).state.creds);
    if (!this.paired) return this.wait("unpaired", onInbound);
    if (!(await lease.tryAcquire())) return this.wait("lease", onInbound);
    // Under the lease: the previous owner (or wa:pair) may have written since the first read.
    const authState = await createAuthState(store);
    this.paired = isPaired(authState.state.creds);
    if (!this.paired || this.stopped) {
      await lease.release();
      return this.stopped ? undefined : this.wait("unpaired", onInbound);
    }
    this.waiting = undefined;
    this.opts.log("whatsapp: lease taken; connecting");
    const options: BaileysAdapterOptions = {
      shard: this.opts.shard,
      authState,
      canMessage: this.opts.canMessage,
      pacer: this.opts.pacer,
      logger: quietBaileysLogger(this.opts.log, (problem) => this.opts.stats?.problem(problem)),
      inboundPolicy: this.opts.policy,
      onInboundDropped: (reason) => this.opts.log(`whatsapp: inbound dropped (${reason})`),
      onConnectionState: (s) => this.onState(s),
      ...(this.opts.onMembership ? { onMembership: this.opts.onMembership } : {}),
      ...(this.opts.sendReadReceipts ? { sendReadReceipts: true } : {}),
    };
    this.inner = (this.opts.makeAdapter ?? ((o) => new BaileysAdapter(o)))(options);
    await this.inner.start(onInbound);
  }

  private wait(
    reason: Waiting,
    onInbound: (event: InboundEvent) => Promise<void>,
    message?: string,
  ): void {
    if (this.waiting !== reason) {
      this.opts.log(
        message ??
          (reason === "unpaired"
            ? `whatsapp: not paired yet; ${PAIR_HINT}. Waiting.`
            : `whatsapp: shard ${this.opts.shard} is held by another gateway or by wa:pair/wa:unpair; ` +
              "standing by and taking over when it is released"),
      );
      this.waiting = reason;
    }
    this.schedule(onInbound);
  }

  /** Looks again later; a failed look (database hiccup) is logged and retried, never fatal. */
  private schedule(onInbound: (event: InboundEvent) => Promise<void>): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.tryStart(onInbound).catch((e: unknown) => {
        this.opts.log(`whatsapp: checking for a pairing or the lease failed: ${String(e)}`);
        if (!this.stopped && !this.inner) this.schedule(onInbound);
      });
    }, this.opts.pollMs ?? 5_000);
  }

  /**
   * Someone else may own the number now. Fence the store first so nothing more is written, close
   * the socket without flushing creds, and let the process exit.
   */
  private leaseLost(): void {
    if (this.stopped) return;
    this.opts.store.fence();
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const inner = this.inner;
    this.inner = undefined;
    this.opts.log("whatsapp: LEASE LOST (lock connection gone); closing the socket and exiting");
    void (inner?.stop() ?? Promise.resolve())
      .catch(() => undefined)
      .finally(() => this.opts.onLeaseLost());
  }

  private onState(s: WhatsAppConnectionState): void {
    const { log } = this.opts;
    if (s.status === "reconnecting") {
      this.opts.stats?.reconnect();
      log(`whatsapp: reconnecting in ${s.delayMs} ms (code ${s.code ?? "none"})`);
    } else if (s.status === "logged_out" || s.status === "replaced" || s.status === "forbidden") {
      void this.halt(s.status, s.code);
    } else {
      log(`whatsapp: ${s.status}`);
    }
  }

  /**
   * 401/403/440: store the halt marker so no restart reconnects, close the socket, give the lease
   * back (so wa:unpair/wa:pair/wa:resume can run) and wait for a human to clear it.
   */
  private async halt(status: HaltStatus, code: number | undefined): Promise<void> {
    const { store, lease, log } = this.opts;
    const inner = this.inner;
    this.inner = undefined;
    this.halted = true;
    const record: HaltRecord = {
      status,
      ...(code === undefined ? {} : { code }),
      at: new Date().toISOString(),
    };
    try {
      await writeHalt(store, status, code);
    } catch (error: unknown) {
      // Kept in memory instead: this process stays halted; a restart would try once more.
      this.unsavedHalt = record;
      log(`whatsapp: could not store the halt marker: ${String(error)}`);
    }
    log(haltMessage(record));
    this.waiting = "halted";
    await inner?.stop().catch(() => undefined);
    if (lease.held) {
      await lease
        .release()
        .catch((e: unknown) => log(`whatsapp: lease release failed: ${String(e)}`));
    }
    if (this.onInbound) this.schedule(this.onInbound);
  }
}

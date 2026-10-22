import { createServer } from "node:http";
import type { ChannelAdapter } from "@rift/channels";
import { LiveWhatsAppAdapter } from "./whatsapp/live-adapter.js";
import type { BaileysProblem } from "./whatsapp/logging.js";

/** Default port of the gateway's local `/health` endpoint (`WA_HEALTH_PORT`). */
export const DEFAULT_HEALTH_PORT = 4600;

/**
 * Counters for `/health`, in memory since the process started. Counts and times only: never an
 * id, a number or message text.
 */
export class GatewayStats {
  lastInboundAt: Date | null = null;
  lastOutboundAt: Date | null = null;
  reconnects = 0;
  decryptFailures = 0;
  transactionFailures = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  inbound(): void {
    this.lastInboundAt = this.now();
  }

  outbound(): void {
    this.lastOutboundAt = this.now();
  }

  reconnect(): void {
    this.reconnects += 1;
  }

  /** Wired to `quietBaileysLogger`'s `onProblem`. */
  problem(problem: BaileysProblem): void {
    if (problem === "decrypt_failure") this.decryptFailures += 1;
    else if (problem === "transaction_failure") this.transactionFailures += 1;
  }
}

export interface HealthSnapshot {
  driver: string;
  connected: boolean;
  /** `null` where it does not apply (the simulator has no pairing or lease). */
  paired: boolean | null;
  leaseHeld: boolean | null;
  halted: boolean | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  reconnects: number;
  decryptFailures: number;
  transactionFailures: number;
  /** Sends this UTC day, against the daily cap. */
  sentToday: number;
  /**
   * Linked phones' read-only sessions on this gateway (ADR-0030): how many run and how many are
   * linked. Numbers only, never an id. There is no limit per parent, so this is the memory watch.
   * `null` when they don't run here (kill switch off, or the simulator).
   */
  ownWhatsApp: { sessions: number; linked: number } | null;
}

/** What `/health` reads from the own-WhatsApp manager (`OwnWaManager.counts()`). */
export interface OwnWaCounts {
  counts(): { sessions: number; linked: number };
}

/**
 * `GET /health` on 127.0.0.1 only (never exposed). Always 200 while the process runs; read
 * `connected` and `halted` for the channel's state. Failing to listen (port taken, e.g. a standby
 * gateway on the same host) is logged and never stops the gateway.
 */
export function startHealthServer(opts: {
  port: number;
  snapshot: () => HealthSnapshot;
  log: (line: string) => void;
}): Promise<{ port: number; close: () => Promise<void> } | null> {
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(opts.snapshot()));
  });
  return new Promise((resolve) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      opts.log(`health: not listening on 127.0.0.1:${opts.port} (${error.code ?? "error"})`);
      resolve(null);
    });
    server.listen(opts.port, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : opts.port;
      resolve({
        port,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

/** The `/health` body from the adapter's state and the counters. */
export function healthSnapshot(
  driver: string,
  adapter: ChannelAdapter,
  stats: GatewayStats,
  sentToday: number,
  ownWa: OwnWaCounts | null = null,
): HealthSnapshot {
  const own = ownWa?.counts();
  const live = adapter instanceof LiveWhatsAppAdapter ? adapter.status() : null;
  return {
    driver,
    connected: adapter.isConnected?.() ?? true,
    paired: live?.paired ?? null,
    leaseHeld: live?.leaseHeld ?? null,
    halted: live?.halted ?? null,
    lastInboundAt: stats.lastInboundAt?.toISOString() ?? null,
    lastOutboundAt: stats.lastOutboundAt?.toISOString() ?? null,
    reconnects: stats.reconnects,
    decryptFailures: stats.decryptFailures,
    transactionFailures: stats.transactionFailures,
    sentToday,
    ownWhatsApp: own ? { sessions: own.sessions, linked: own.linked } : null,
  };
}

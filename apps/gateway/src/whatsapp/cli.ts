import {
  BaileysAdapter,
  createAuthState,
  OutboundPacer,
  type StoredAuthState,
  type WhatsAppConnectionState,
} from "@rift/channels";
import { createDatabase } from "@rift/db";
import { authKeyProviderFromEnv, PgAuthStore } from "./auth-store.js";
import { PgShardLease } from "./lease.js";
import { guardConsole, quietBaileysLogger } from "./logging.js";

/** Plain terminal output for the pairing CLIs (not a service log). */
export const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/**
 * The auth store of `WA_SHARD` (default 0), as the gateway uses it, under the shard's lease
 * (ADR-0002 §2). Fails fast, without touching the store, if a gateway or another CLI holds it.
 * `close` gives the lease back.
 */
export async function openStore(): Promise<{ store: PgAuthStore; close: () => Promise<void> }> {
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL is not set (source .dev/env.sh first)");
  const shard = Number(process.env["WA_SHARD"] ?? 0);
  const lease = new PgShardLease({ connectionString: url, shard });
  if (!(await lease.tryAcquire())) {
    await lease.release();
    say(
      `Shard ${shard} is in use: a running gateway (or another wa:pair/wa:unpair/wa:resume) holds ` +
        "its lease. Stop it first (pnpm dev:down), then try again.",
    );
    process.exit(1);
  }
  const { db, pool } = createDatabase(url);
  const store = new PgAuthStore(db, shard, authKeyProviderFromEnv(process.env));
  lease.onLost(() => {
    store.fence();
    say("Lost the shard lease (database connection dropped); stopping without saving.");
    process.exit(1);
  });
  return {
    store,
    close: async () => {
      await lease.release();
      await pool.end();
    },
  };
}

/**
 * A Baileys adapter for the CLIs only: it accepts no inbound message (empty allowlist) and may
 * send nothing, so pairing and unpairing never touch anyone's chats.
 */
export async function cliAdapter(
  store: PgAuthStore,
  onState: (s: WhatsAppConnectionState) => void,
  onQr?: (qr: string) => void,
): Promise<{ adapter: BaileysAdapter; authState: StoredAuthState }> {
  guardConsole(say);
  const authState = await createAuthState(store);
  const adapter = new BaileysAdapter({
    shard: Number(process.env["WA_SHARD"] ?? 0),
    authState,
    canMessage: () => Promise.resolve({ allowed: false, reason: "not_allowlisted" }),
    pacer: new OutboundPacer({ perMinute: 1, burst: 1, jitterMs: [0, 0] }),
    logger: quietBaileysLogger((line) => say(line)),
    inboundPolicy: { allowedSenders: new Set(), allowedGroups: new Set() },
    onConnectionState: onState,
    ...(onQr ? { onQr } : {}),
  });
  return { adapter, authState };
}

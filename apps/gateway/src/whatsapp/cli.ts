import {
  BaileysAdapter,
  createAuthState,
  OutboundPacer,
  type StoredAuthState,
  type WhatsAppConnectionState,
} from "@rift/channels";
import { createDatabase } from "@rift/db";
import { authKeyProviderFromEnv, PgAuthStore } from "./auth-store.js";
import { guardConsole, quietBaileysLogger } from "./logging.js";

/** Plain terminal output for the pairing CLIs (not a service log). */
export const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/** The auth store of `WA_SHARD` (default 0), as the gateway uses it. */
export function openStore(): { store: PgAuthStore; close: () => Promise<void> } {
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL is not set (source .dev/env.sh first)");
  const { db, pool } = createDatabase(url);
  const shard = Number(process.env["WA_SHARD"] ?? 0);
  const store = new PgAuthStore(db, shard, authKeyProviderFromEnv(process.env));
  return { store, close: () => pool.end() };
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

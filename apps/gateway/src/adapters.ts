import {
  type ChannelAdapter,
  type MembershipEvent,
  type OutboundPacer,
  type SendDecision,
  type SendTarget,
  SimulatorAdapter,
} from "@rift/channels";
import type { Database } from "@rift/db";
import { authKeyProviderFromEnv, PgAuthStore } from "./whatsapp/auth-store.js";
import { allowlistedOnly, whatsAppPolicyFromEnv } from "./whatsapp/config.js";
import { LiveWhatsAppAdapter } from "./whatsapp/live-adapter.js";

export interface AdapterInput {
  driver: string;
  shard: number;
  db: Database;
  canMessage: (target: SendTarget) => Promise<SendDecision>;
  pacer: OutboundPacer;
  log: (line: string) => void;
  onMembership: (event: MembershipEvent) => void;
  env?: Readonly<Record<string, string | undefined>>;
}

/**
 * `sim`: the local WhatsApp simulator (apps/wa-sim). `baileys`: real WhatsApp (ADR-0002) with the
 * encrypted Postgres auth store; refuses to start without an allowlist or an explicit WA_OPEN=1.
 * A dedicated Rift number (WA_OPEN=1) also sends blue ticks. Group membership is reported for
 * every group in open mode and only for allowlisted groups otherwise.
 */
export function createAdapter(input: AdapterInput): ChannelAdapter {
  const env = input.env ?? process.env;
  if (input.driver === "sim") {
    return new SimulatorAdapter({
      shard: input.shard,
      url: env["WA_SIM_URL"] ?? "ws://localhost:4800/bot",
      token: env["WA_SIM_BOT_TOKEN"] ?? "dev-bot-token",
      canMessage: input.canMessage,
      pacer: input.pacer,
      onConnectionState: (s) => input.log(`simulator: ${s.status}`),
      onInboundError: (e) => input.log(`inbound failed: ${String(e)}`),
      onMembership: (e) =>
        input.onMembership({
          channel: "whatsapp",
          shard: input.shard,
          groupId: e.chatId,
          groupName: e.chatName,
          action: e.action,
          actor: e.actor,
          participants: e.participants,
          members: e.members,
          at: new Date(e.timestamp),
        }),
    });
  }
  if (input.driver === "baileys") {
    const { policy, open } = whatsAppPolicyFromEnv(env);
    input.log(
      open
        ? "whatsapp: OPEN mode (WA_OPEN=1): anyone may message Rift on this number"
        : `whatsapp: allowlist mode (${policy.allowedSenders?.size ?? 0} senders, ${policy.allowedGroups.size} groups); everyone else is ignored`,
    );
    return new LiveWhatsAppAdapter({
      shard: input.shard,
      store: new PgAuthStore(input.db, input.shard, authKeyProviderFromEnv(env)),
      policy,
      canMessage: allowlistedOnly(policy, input.canMessage),
      pacer: input.pacer,
      log: input.log,
      onMembership: input.onMembership,
      sendReadReceipts: open,
    });
  }
  throw new Error(`WA_DRIVER=${input.driver} is not supported (use "sim" or "baileys")`);
}

import {
  type ChannelAdapter,
  type MembershipEvent,
  type OutboundPacer,
  type SendDecision,
  type SendTarget,
  SimulatorAdapter,
} from "@rift/channels";
import type { Database } from "@rift/db";

export interface AdapterInput {
  driver: string;
  shard: number;
  db: Database;
  canMessage: (target: SendTarget) => Promise<SendDecision>;
  pacer: OutboundPacer;
  log: (line: string) => void;
  onMembership: (event: MembershipEvent) => void;
}

/**
 * `sim`: the local WhatsApp simulator (apps/wa-sim). `baileys`: real WhatsApp (ADR-0002); needs the
 * encrypted Postgres auth store, which lands with the deployment work.
 */
export function createAdapter(input: AdapterInput): ChannelAdapter {
  if (input.driver === "sim") {
    return new SimulatorAdapter({
      shard: input.shard,
      url: process.env["WA_SIM_URL"] ?? "ws://localhost:4800/bot",
      token: process.env["WA_SIM_BOT_TOKEN"] ?? "dev-bot-token",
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
  throw new Error(`WA_DRIVER=${input.driver} is not wired yet (use "sim" for local development)`);
}

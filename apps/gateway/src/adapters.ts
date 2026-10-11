import type { ChannelAdapter, OutboundPacer, SendDecision, SendTarget } from "@rift/channels";
import type { Database } from "@rift/db";

export interface AdapterInput {
  driver: string;
  shard: number;
  db: Database;
  canMessage: (target: SendTarget) => Promise<SendDecision>;
  pacer: OutboundPacer;
}

/**
 * `sim`: the local WhatsApp simulator (apps/wa-sim). `baileys`: real WhatsApp (ADR-0002); needs the
 * encrypted Postgres auth store, which lands with the deployment work.
 */
export async function createAdapter(input: AdapterInput): Promise<ChannelAdapter> {
  if (input.driver === "sim") {
    const channels = (await import("@rift/channels")) as Record<string, unknown>;
    const Sim = channels["SimulatorAdapter"] as
      | (new (o: {
          shard: number;
          url: string;
          token: string;
          canMessage: AdapterInput["canMessage"];
          pacer: OutboundPacer;
        }) => ChannelAdapter)
      | undefined;
    if (!Sim) throw new Error("SimulatorAdapter is not available in @rift/channels yet");
    return new Sim({
      shard: input.shard,
      url: process.env["WA_SIM_URL"] ?? "ws://localhost:4800/bot",
      token: process.env["WA_SIM_BOT_TOKEN"] ?? "dev-bot-token",
      canMessage: input.canMessage,
      pacer: input.pacer,
    });
  }
  throw new Error(`WA_DRIVER=${input.driver} is not wired yet (use "sim" for local development)`);
}

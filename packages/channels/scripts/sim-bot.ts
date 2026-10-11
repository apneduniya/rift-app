/**
 * The demo bot against the local WhatsApp simulator (dev only, never deployed).
 *
 *   pnpm --filter @rift/wa-sim dev            # terminal 1: simulator on http://localhost:4800
 *   pnpm --filter @rift/channels sim-bot      # terminal 2: logs in as Rift
 *
 * Env: WA_SIM_URL (default ws://localhost:4800/bot), WA_SIM_BOT_TOKEN (default dev token),
 * WA_SIM_PROBE_TO (someone who never wrote to Rift; default the seeded "Ravi (driver)").
 */
import { DemoBot, OutboundPacer, SimulatorAdapter } from "../src/index.js";

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function main(): Promise<void> {
  const env = process.env;
  const bot = new DemoBot({
    shard: 0,
    probeTo: env["WA_SIM_PROBE_TO"] ?? "+99910000003",
    log: say,
  });
  const adapter = new SimulatorAdapter({
    url: env["WA_SIM_URL"] ?? "ws://localhost:4800/bot",
    token: env["WA_SIM_BOT_TOKEN"] ?? "rift-sim-dev-token",
    shard: 0,
    canMessage: bot.canMessage,
    pacer: new OutboundPacer({ perMinute: 20, burst: 3, jitterMs: [400, 1200] }),
    onConnectionState: (s) => say(`[state] ${JSON.stringify(s)}`),
    onInboundError: (error) => say(`[error] inbound handler failed: ${String(error)}`),
    onMembership: (e) =>
      say(`[membership] ${e.action} in "${e.chatName}" by …${e.actor.slice(-4)}`),
  });
  await adapter.start(bot.handlerFor(adapter));
  say("Waiting for the simulator. Ctrl-C to stop.");

  const shutdown = () => {
    adapter.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
});

/**
 * WhatsApp simulator for local dev (never deployed).
 *
 *   pnpm --filter @rift/wa-sim dev      # UI with hot reload + server, http://localhost:4800
 *   pnpm --filter @rift/wa-sim start    # built UI
 *   … -- --reset                        # wipe .data/ and re-seed
 *
 * Env: WA_SIM_PORT (4800), WA_SIM_HOST (127.0.0.1), WA_SIM_BOT_TOKEN, WA_SIM_RIFT_PHONE
 * (+99900000000), WA_SIM_DATA_DIR (apps/wa-sim/.data).
 */
import { join } from "node:path";
import { stdoutLogger } from "./log.js";
import { createSimServer, DEFAULT_BOT_TOKEN, type SimServerOptions } from "./server.js";

const APP_DIR = join(import.meta.dirname, "..", "..");

async function main(): Promise<void> {
  const env = process.env;
  const dev = process.argv.includes("--dev");
  const opts: SimServerOptions = {
    port: Number(env["WA_SIM_PORT"] ?? 4800),
    host: env["WA_SIM_HOST"] ?? "127.0.0.1",
    dataDir: env["WA_SIM_DATA_DIR"] ?? join(APP_DIR, ".data"),
    reset: process.argv.includes("--reset"),
    botToken: env["WA_SIM_BOT_TOKEN"] ?? DEFAULT_BOT_TOKEN,
    log: stdoutLogger,
  };
  if (env["WA_SIM_RIFT_PHONE"]) opts.riftPhone = env["WA_SIM_RIFT_PHONE"];
  if (dev) {
    // Vite only in dev; imported lazily so `start` never needs it.
    const { createServer } = await import("vite");
    opts.devMiddleware = async (server) => {
      const vite = await createServer({
        configFile: join(APP_DIR, "vite.config.ts"),
        server: { middlewareMode: true, hmr: { server } },
        appType: "spa",
      });
      return vite.middlewares;
    };
  } else {
    opts.uiDir = join(APP_DIR, "dist", "ui");
  }
  const sim = await createSimServer(opts);
  stdoutLogger(`ready on ${sim.url}  (bot endpoint ws://localhost:${sim.port}/bot)`);
  if (!env["WA_SIM_BOT_TOKEN"]) stdoutLogger("bot token: the default dev token");

  const shutdown = () => {
    sim.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
});

import { type ChannelAdapter, OutboundPacer } from "@rift/channels";
import { createDatabase, hasConnectedPlan, isSettingUp } from "@rift/db";
import { dbosTurnEnqueuer } from "./enqueue.js";
import { Gateway, RecentSenders, replyFirstGate } from "./gateway.js";
import { createAdapter } from "./adapters.js";
import { DEFAULT_HEALTH_PORT, GatewayStats, healthSnapshot, startHealthServer } from "./health.js";
import { PgShardLease } from "./whatsapp/lease.js";
import { guardConsole } from "./whatsapp/logging.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const databaseUrl = required("DATABASE_URL");
const { db } = createDatabase(databaseUrl);
const shard = Number(process.env["WA_SHARD"] ?? 0);
const recentSenders = new RecentSenders();
const log = (line: string) => process.stderr.write(`${line}\n`);
const driver = process.env["WA_DRIVER"] ?? "sim";
const baileys = driver === "baileys";
const stats = new GatewayStats();
// libsignal prints whole Signal sessions (private keys included) to the console.
if (baileys) guardConsole(log);
let adapter: ChannelAdapter;
try {
  adapter = createAdapter({
    driver,
    shard,
    db,
    stats,
    canMessage: replyFirstGate(db, recentSenders),
    pacer: new OutboundPacer({ perMinute: 20, burst: 5, jitterMs: [100, 400] }),
    log,
    onMembership: (event) => {
      gateway.onMembership(event).catch((e: unknown) => log(`membership: ${String(e)}`));
    },
    ...(baileys
      ? {
          lease: new PgShardLease({ connectionString: databaseUrl, shard, log }),
          // Exit at once, without the clean stop: that would flush creds the new owner now holds.
          onLeaseLost: () => process.exit(1),
        }
      : {}),
  });
} catch (error: unknown) {
  log(`gateway: not starting: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const turns = await dbosTurnEnqueuer(required("DBOS_DATABASE_URL"));
const gateway = new Gateway({
  db,
  adapter,
  shard,
  codeHashKey: required("CODE_HASH_KEY"),
  enqueueTurn: turns.enqueue,
  recentSenders,
  riftNumber: process.env["WA_RIFT_NUMBER"] ?? "+99900000000",
  links: {
    setupUrl: process.env["SIGNUP_URL"] ?? "http://localhost:3000/start",
    supportEmail: process.env["RIFT_SUPPORT_EMAIL"] ?? "help@otie.example.com",
  },
  hasAiPlan: (userId) => hasConnectedPlan(db, userId),
  isSettingUp: (userId) => isSettingUp(db, userId),
  ...(process.env["PUBLIC_URL"] && process.env["CONNECT_LINK_KEY"]
    ? {
        connectLinks: {
          baseUrl: process.env["PUBLIC_URL"],
          key: process.env["CONNECT_LINK_KEY"],
        },
      }
    : {}),
  ...(process.env["PAGE_BASE_URL"] ? { pageBaseUrl: process.env["PAGE_BASE_URL"] } : {}),
  log,
  stats,
});
await gateway.start();
const health = await startHealthServer({
  port: Number(process.env["WA_HEALTH_PORT"] ?? DEFAULT_HEALTH_PORT),
  snapshot: () => healthSnapshot(driver, adapter, stats, gateway.sentToday),
  log,
});
process.stdout.write(
  `gateway running (shard ${shard}, driver ${driver}${health ? `, health on 127.0.0.1:${health.port}/health` : ""})\n`,
);

const stop = () => {
  void gateway
    .stop()
    .then(() => health?.close())
    .then(() => turns.close())
    .finally(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

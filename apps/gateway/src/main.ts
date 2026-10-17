import { type ChannelAdapter, OutboundPacer } from "@rift/channels";
import { createDatabase, hasConnectedPlan } from "@rift/db";
import { dbosTurnEnqueuer } from "./enqueue.js";
import { Gateway, RecentSenders, replyFirstGate } from "./gateway.js";
import { createAdapter } from "./adapters.js";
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
const baileys = process.env["WA_DRIVER"] === "baileys";
// libsignal prints whole Signal sessions (private keys included) to the console.
if (baileys) guardConsole(log);
let adapter: ChannelAdapter;
try {
  adapter = createAdapter({
    driver: process.env["WA_DRIVER"] ?? "sim",
    shard,
    db,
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
    supportEmail: process.env["RIFT_SUPPORT_EMAIL"] ?? "help@rift.example.com",
  },
  hasAiPlan: (userId) => hasConnectedPlan(db, userId),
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
});
await gateway.start();
process.stdout.write(
  `gateway running (shard ${shard}, driver ${process.env["WA_DRIVER"] ?? "sim"})\n`,
);

const stop = () => {
  void gateway
    .stop()
    .then(() => turns.close())
    .finally(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

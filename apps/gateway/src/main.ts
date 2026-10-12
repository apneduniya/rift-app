import { OutboundPacer } from "@rift/channels";
import { createDatabase } from "@rift/db";
import { dbosTurnEnqueuer } from "./enqueue.js";
import { Gateway, RecentSenders, replyFirstGate } from "./gateway.js";
import { createAdapter } from "./adapters.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const { db } = createDatabase(required("DATABASE_URL"));
const shard = Number(process.env["WA_SHARD"] ?? 0);
const recentSenders = new RecentSenders();
const log = (line: string) => process.stderr.write(`${line}\n`);
const adapter = createAdapter({
  driver: process.env["WA_DRIVER"] ?? "sim",
  shard,
  db,
  canMessage: replyFirstGate(db, recentSenders),
  pacer: new OutboundPacer({ perMinute: 20, burst: 5, jitterMs: [100, 400] }),
  log,
  onMembership: (event) => {
    gateway.onMembership(event).catch((e: unknown) => log(`membership: ${String(e)}`));
  },
});
const turns = await dbosTurnEnqueuer(required("DBOS_DATABASE_URL"));
const gateway = new Gateway({
  db,
  adapter,
  shard,
  codeHashKey: required("CODE_HASH_KEY"),
  enqueueTurn: turns.enqueue,
  recentSenders,
  riftNumber: process.env["WA_RIFT_NUMBER"] ?? "+99900000000",
  waitlistUrl: process.env["WAITLIST_URL"] ?? "https://rift.example.com/waitlist",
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

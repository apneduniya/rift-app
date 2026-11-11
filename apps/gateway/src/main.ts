import { type ChannelAdapter, OutboundPacer } from "@rift/channels";
import type { Boxes } from "@rift/box-manager";
import { boxesFromEnv } from "@rift/box-runtime";
import {
  createDatabase,
  hasConnectedPlan,
  hasOwnConnectedPlan,
  isSettingUp,
  planProvider,
  optState,
  resolveIdentity,
  withSystem,
} from "@rift/db";
import { BoxWaker } from "./wake.js";
import { dbosTurnEnqueuer, MAX_FORWARD_WAIT_SECONDS, parseForwardWait } from "./enqueue.js";
import { Gateway, type GatewayMedia, RecentSenders, replyFirstGate } from "./gateway.js";
import { createAdapter } from "./adapters.js";
import { DEFAULT_HEALTH_PORT, GatewayStats, healthSnapshot, startHealthServer } from "./health.js";
import { PgShardLease } from "./whatsapp/lease.js";
import { authKeyProviderFromEnv } from "./whatsapp/auth-store.js";
import { makeReadOnlyBaileysSocket } from "@rift/channels";
import {
  OwnWaManager,
  ownWaEnabled,
  retentionDays,
  startOwnWaRetention,
} from "./own-whatsapp/manager.js";
import { PgSessionLocks } from "./own-whatsapp/locks.js";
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
const riftNumber = process.env["WA_RIFT_NUMBER"] ?? "+99900000000";
// TURN_FORWARD_WAIT_SECONDS: how long a forward waits for the note sent with it (0 turns it off).
const forwardWait = parseForwardWait(process.env["TURN_FORWARD_WAIT_SECONDS"]);
if (forwardWait.invalid)
  log(
    `gateway: TURN_FORWARD_WAIT_SECONDS isn't 0–${MAX_FORWARD_WAIT_SECONDS} seconds; using ${forwardWait.seconds}`,
  );
const turns = await dbosTurnEnqueuer(required("DBOS_DATABASE_URL"), {
  forwardWaitSeconds: forwardWait.seconds,
});
// Attachments go to the household box the person's turns run in (ADR-0014 as built), so the
// gateway resolves and starts boxes like the worker does (same BOX_MODE and box secret key).
let media: GatewayMedia | undefined;
let waker: BoxWaker | undefined;
try {
  const boxes: Boxes = boxesFromEnv(db, process.env);
  const devProvider = process.env["WORKER_DEV_PROVIDER"];
  const fallback = devProvider === "claude" || devProvider === "codex" ? devProvider : null;
  // Wake on the first message (ADR-0016 §8). BOX_WAKE_ON_MESSAGE=0 turns it off.
  if (process.env["BOX_WAKE_ON_MESSAGE"] !== "0")
    waker = new BoxWaker({
      wake: async ({ channel, from }, need) => {
        const userId = await withSystem(db, (tx) => resolveIdentity(tx, channel, from));
        if (!userId || (await isSettingUp(db, userId))) return;
        // Sent STOP (OT-002): no turn will run, so no box start.
        if ((await withSystem(db, (tx) => optState(tx, channel, from))) === "out") return;
        const provider = (await planProvider(db, userId)) ?? fallback;
        if (provider) await boxes.forTurn(userId, provider, need);
      },
      log,
    });
  media = {
    box: async (userId, need) => {
      const provider = (await planProvider(db, userId)) ?? fallback;
      return provider ? ((await boxes.forTurn(userId, provider, need))?.endpoint ?? null) : null;
    },
    release: (endpoint) => boxes.release(endpoint),
    // Developer hints ("run scripts/dev/whisper.sh") only on a developer's machine, never to users.
    devHints: !process.env["RIFT_ENV"],
  };
} catch (error: unknown) {
  log(
    `gateway: attachments stay unopened (${error instanceof Error ? error.message : String(error)})`,
  );
}
const deployed = Boolean(process.env["RIFT_ENV"]);
const gateway = new Gateway({
  db,
  adapter,
  shard,
  codeHashKey: required("CODE_HASH_KEY"),
  enqueueTurn: turns.enqueue,
  recentSenders,
  riftNumber,
  // Deployed (RIFT_ENV set): real addresses only, never the local placeholders.
  links: {
    setupUrl: deployed
      ? required("SIGNUP_URL")
      : (process.env["SIGNUP_URL"] ?? "http://localhost:3000/start"),
    supportEmail: deployed
      ? required("RIFT_SUPPORT_EMAIL")
      : (process.env["RIFT_SUPPORT_EMAIL"] ?? "help@otie.example.com"),
  },
  hasAiPlan: (userId) => hasConnectedPlan(db, userId),
  hasOwnPlan: (userId) => hasOwnConnectedPlan(db, userId),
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
  ...(media ? { media } : {}),
  ...(waker ? { waker } : {}),
  // Groups are off until WA_GROUPS=1 (Adarsh, 2026-10-31): Otie leaves groups it is added to.
  groups: process.env["WA_GROUPS"] === "1",
});
await gateway.start();
// Parents' own WhatsApp, read-only (ADR-0030). Each person opts in; OWN_WA_READ=0 is the ops kill
// switch. Real WhatsApp only: the simulator has no linked devices.
let ownWa: OwnWaManager | undefined;
// Retention runs whatever the switch or the driver: stored messages never outlive it.
const stopRetention = startOwnWaRetention({ db, days: retentionDays(process.env), log });
if (!ownWaEnabled(process.env)) log("own whatsapp: off (OWN_WA_READ=0)");
if (process.env["WA_GROUPS"] !== "1")
  log("whatsapp: groups off (WA_GROUPS unset): Otie leaves any group it is added to");
else if (!baileys) log("own whatsapp: not run with the simulator (WA_DRIVER=sim)");
else {
  try {
    ownWa = new OwnWaManager({
      db,
      keys: authKeyProviderFromEnv(process.env),
      socketFactory: makeReadOnlyBaileysSocket,
      locks: new PgSessionLocks({ connectionString: databaseUrl, log }),
      log,
      // A parent may link any phone, but never Otie's own number.
      otieNumbers: [riftNumber],
    });
    ownWa.start();
  } catch (error: unknown) {
    log(`own whatsapp: not starting (${error instanceof Error ? error.message : String(error)})`);
  }
}
const health = await startHealthServer({
  port: Number(process.env["WA_HEALTH_PORT"] ?? DEFAULT_HEALTH_PORT),
  snapshot: () => healthSnapshot(driver, adapter, stats, gateway.sentToday, ownWa ?? null),
  log,
});
process.stdout.write(
  `gateway running (shard ${shard}, driver ${driver}${health ? `, health on 127.0.0.1:${health.port}/health` : ""})\n`,
);

const stop = () => {
  stopRetention();
  void (ownWa?.stop() ?? Promise.resolve())
    .then(() => gateway.stop())
    .then(() => health?.close())
    .then(() => turns.close())
    .finally(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

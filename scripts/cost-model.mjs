#!/usr/bin/env node
/**
 * Whole-stack monthly cost model (docs/engineering/cost-model.md). Re-run it when a price or an
 * assumption changes:
 *
 *   node scripts/cost-model.mjs                         # the tables in the doc
 *   node scripts/cost-model.mjs --set convPerUserDay=4  # change an assumption
 *   node scripts/cost-model.mjs --set warm.activeMin=30 --set composio=29
 *   node scripts/cost-model.mjs --json                  # machine-readable
 *
 * Prices were read on 2026-10-18 (sources in the doc). Usage figures are assumptions, not
 * measurements: replace them with real numbers from `app.box_starts` once there is traffic.
 *
 * Box model. Conversations arrive at random (Poisson) within three bands of the household's day:
 * its active hours, the rest of the daytime, and the night. After a conversation the box stays
 * awake for that band's warm window (plus the sweep's lag). The next conversation is warm if it
 * arrives inside the window, else it is a cold start. So, per conversation at rate r per hour
 * with a window of W hours: P(warm) = 1 − e^(−rW), and awake idle time = (1 − e^(−rW)) / r.
 */

/** Every assumption and price, in one place. Override any key with --set a.b=value. */
export const DEFAULTS = {
  usersList: [50, 100],
  /** Users per household, both ends (box per household: fewer households, fewer boxes). */
  usersPerHousehold: [2.5, 2],
  daysPerMonth: 30.4,

  // Usage (assumptions).
  /** Conversations (a short back-and-forth of ~3 messages) a user starts per day. */
  convPerUserDay: 2.5,
  /** Routine runs in the box per household per day (daily summary for admin and co-admin). */
  routinesPerHouseholdDay: 1.5,
  /** Box busy minutes per conversation: ~3 CLI turns plus one voice note transcribed. */
  busyMinPerConv: 1.5,
  /** Share of cold starts that need `standard` (a voice note or a long job): the rest are `small`. */
  standardShare: 0.3,
  /** Hours of the household's day in each band, and the share of conversations in each. */
  bands: {
    active: { hours: 5, share: 0.7 },
    quiet: { hours: 10, share: 0.25 },
    night: { hours: 9, share: 0.05 },
  },
  /** The sweep runs every minute: a box stops on average this long after its window ends. */
  sweepLagMin: 0.5,
  /**
   * School-portal reads (ADR-0025): one throwaway `small` VM per read, a few minutes each with
   * boot. ADR-0025 §5 assumes 2 children × 1 read a day per family. Each read is also a start.
   */
  readsPerHouseholdDay: 2,
  readMin: 3,

  /** Warm windows in minutes: the defaults in packages/box-manager/src/warm.ts. */
  warm: { activeMin: 10, quietMin: 2, nightMin: 1 },
  /** The old fixed window, for comparison. */
  fixedMin: 10,

  // Prices (USD, read 2026-10-18).
  boat: {
    smallPerHour: 0.018,
    standardPerHour: 0.036,
    /** The plan's price comes back in full as sandbox time (pricing.md). */
    planUsd: 20,
    startsPerDay: 200,
    /**
     * Minimum billed minutes per start. Boat bills per second (docs and a measured run,
     * cost-model.md), so 0. Set 1 for per-minute or 60 for per-started-hour billing.
     */
    minBilledMinPerStart: 0,
  },
  fixed: {
    ec2: 0.0424 * 730, // t4g.medium, ap-southeast-1
    ebs: 40 * 0.096, // gp3: root + Postgres volume
    ebsSnapshots: 20 * 0.05, // 7 daily, incremental
    s3Backups: 0.5, // WAL archive + base backups, ~10 GB + requests
    publicIpv4: 0.005 * 730,
    kms: 3, // app, vault and box-secret keys; requests inside the free 20k
    cloudwatch: 0, // inside the free tier (10 metrics, 10 alarms, 5 GB logs)
    egress: 0, // under the free 100 GB/month
    cloudflare: 0, // Free plan: DNS, proxy, Tunnel
    domain: 18.48 / 12, // heyotie.com .com renewal
    whatsappSim: (10 * 0.7817 * 30.4) / 30, // SIMBA SGD 10 per 30 days
    monitoring: 0, // Sentry Developer + an uptime free tier
    email: 0, // Resend free tier (not verified)
    transcription: 0, // whisper.cpp in the box: its compute is in the box line
    embeddings: 0.05, // not built yet; ~$0.02 per million tokens
  },
  /** Exceptions, counted separately: set to 0 to leave them out. */
  composio: 0, // Hobby $0; Pro is $29 (ADR-0019 says Pro + ZDR before real users)
  staging: 0, // t4g.small office hours + 20 GB gp3 ≈ $6.5 (ADR-0012)

  /**
   * "Your own WhatsApp" (ADR-0030): one read-only linked-device socket per opted-in parent, on
   * the gateway (the shared t4g.medium), and the picked chats' messages in Postgres. No box
   * start per message: the model reads them inside a turn the person already started.
   */
  ownWa: {
    /** Share of users who are parents (admin, co-admin): only they can link (ADR-0030 §1). */
    parentShare: 0.8,
    /** Share of parents who link a WhatsApp (assumption). */
    optInShare: 0.5,
    /**
     * Phones each of those parents links (ADR-0030 as amended 2026-10-22: any phone, no limit).
     * The base table assumes 1; `multiPhone` prints the 2-3 phones a parent scenario.
     */
    phonesPerParent: 1,
    multiPhone: [2, 3],
    /**
     * Memory per live session, MB. `floor` is measured (packages/channels/scripts/
     * measure-socket-memory.ts: 0.5–0.8 MB RSS for an idle socket, 2026-10-21); `plan` and
     * `worst` add Signal sessions, sender keys and caches of a paired account (estimates).
     */
    memMb: { floor: 0.8, plan: 5, worst: 15 },
    /** Chats each person picks, messages per picked chat per day (a busy class group ≈ 100). */
    chatsPerSession: 4,
    msgsPerChatDay: 30,
    /** Stored message row with indexes, bytes (text is capped at 4,000 characters). */
    bytesPerMsg: 400,
    retentionDays: 60,
    /** The server's RAM and what the rest of the stack is assumed to use, MB (ADR-0012 v1). */
    serverMb: 4096,
    stackMb: 2600,
    /** The next instance up if the sessions don't fit: t4g.large, +$0.0424/h. */
    upsizeUsd: 0.0424 * 730,
    /**
     * KMS requests per session a month. Each session has one data key for its whole life
     * (ADR-0030 §3): one GenerateDataKey when it pairs, then one Decrypt each time a gateway
     * starts it (a deploy or restart a day assumed, plus a relink). Signal key writes (about
     * 1,000 a day for a busy parent) are sealed locally and cost nothing.
     */
    kmsCallsPerSessionMonth: 32,
    /** KMS: $0.03 per 10,000 requests; the first 20,000 a month are free (shared with the rest). */
    kmsPer10k: 0.03,
  },
};

const out = (line) => process.stdout.write(`${line}\n`);
const money = (n) => `$${n.toFixed(2)}`;

/** Box hours, starts and dollars per month for one household under one window per band. */
export function boxMonth(a, households, users, windowMin) {
  const convPerHhDay = (users / households) * a.convPerUserDay + a.routinesPerHouseholdDay;
  let awakeHours = 0;
  let starts = 0;
  for (const [band, { hours, share }] of Object.entries(a.bands)) {
    const conv = convPerHhDay * share; // per household per day
    if (conv === 0) continue;
    const r = conv / hours; // per hour
    const w = (windowMin[band] + a.sweepLagMin) / 60;
    const warmHit = 1 - Math.exp((-r * windowMin[band]) / 60);
    starts += conv * (1 - warmHit);
    awakeHours += conv * (a.busyMinPerConv / 60) + conv * ((1 - Math.exp(-r * w)) / r);
  }
  const perDay = { awakeHours, starts };
  const priceHour =
    (1 - a.standardShare) * a.boat.smallPerHour + a.standardShare * a.boat.standardPerHour;
  // Billing increment: each run is billed at least `minBilledMinPerStart`.
  const minRun = a.boat.minBilledMinPerStart / 60;
  const runHours = starts > 0 ? awakeHours / starts : 0;
  const billedBoxDay = starts * Math.max(runHours, minRun);
  const reads = households * a.readsPerHouseholdDay;
  const readHours = reads * Math.max(a.readMin / 60, minRun);
  const fleetHours = households * billedBoxDay * a.daysPerMonth;
  const browserHoursMonth = readHours * a.daysPerMonth;
  const browserCompute = browserHoursMonth * a.boat.smallPerHour;
  const compute = fleetHours * priceHour + browserCompute;
  const fleetStartsDay = households * starts + reads;
  return { perDay, fleetHours, browserHoursMonth, browserCompute, compute, fleetStartsDay };
}

/** Sessions, gateway memory and stored rows for the personal read-only sessions (ADR-0030). */
export function ownWaMonth(a, users) {
  const o = a.ownWa;
  const sessions = Math.round(users * o.parentShare * o.optInShare * o.phonesPerParent);
  const mem = Object.fromEntries(Object.entries(o.memMb).map(([k, mb]) => [k, sessions * mb]));
  const msgsDay = sessions * o.chatsPerSession * o.msgsPerChatDay;
  const rows = msgsDay * o.retentionDays;
  const storedMb = (rows * o.bytesPerMsg) / 1024 / 1024;
  const headroomMb = o.serverMb - o.stackMb;
  const fits = mem.worst + storedMb / 10 < headroomMb; // ~10% of the table hot in shared buffers
  const kmsUsd = ((sessions * o.kmsCallsPerSessionMonth) / 10_000) * o.kmsPer10k;
  return {
    sessions,
    mem,
    msgsDay,
    rows,
    storedMb,
    headroomMb,
    fits,
    kmsUsd,
    extraUsd: (fits ? 0 : o.upsizeUsd) + kmsUsd,
    boxStarts: 0,
  };
}

export function model(a) {
  const fixedTotal = Object.values(a.fixed).reduce((s, v) => s + v, 0);
  const exceptions = a.composio + a.staging;
  const rows = [];
  for (const users of a.usersList)
    for (const uph of a.usersPerHousehold) {
      const households = Math.round(users / uph);
      const adaptive = boxMonth(a, households, users, {
        active: a.warm.activeMin,
        quiet: a.warm.quietMin,
        night: a.warm.nightMin,
      });
      const fixed = boxMonth(a, households, users, {
        active: a.fixedMin,
        quiet: a.fixedMin,
        night: a.fixedMin,
      });
      const boat = (c) => Math.max(a.boat.planUsd, c);
      rows.push({
        users,
        households,
        adaptive: { ...adaptive, boat: boat(adaptive.compute) },
        fixed: { ...fixed, boat: boat(fixed.compute) },
        total: fixedTotal + exceptions + boat(adaptive.compute),
        totalFixedWindow: fixedTotal + exceptions + boat(fixed.compute),
      });
    }
  const ownWa = a.usersList.map((users) => ({ users, ...ownWaMonth(a, users) }));
  // Parents linking 2-3 phones each (their own, a child's, a work phone).
  const ownWaMulti = a.ownWa.multiPhone.flatMap((phones) =>
    a.usersList.map((users) => ({
      users,
      phones,
      ...ownWaMonth({ ...a, ownWa: { ...a.ownWa, phonesPerParent: phones } }, users),
    })),
  );
  return { fixedTotal, exceptions, rows, ownWa, ownWaMulti };
}

function set(obj, path, value) {
  const keys = path.split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
  const last = keys.at(-1);
  o[last] = Array.isArray(o[last]) ? value.split(",").map(Number) : Number(value);
}

function main(argv) {
  const a = structuredClone(DEFAULTS);
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--set") set(a, ...argv[++i].split("="));
  const m = model(a);
  if (argv.includes("--json")) return out(JSON.stringify(m, null, 2));
  out(`Fixed (non-box) lines: ${money(m.fixedTotal)}; exceptions counted: ${money(m.exceptions)}`);
  out(`Boat plan floor: ${money(a.boat.planUsd)} (returned as sandbox time)\n`);
  out(
    "| Users | Households | Box hours/mo | Browser-read hours/mo | Boat compute | Boat bill | " +
      `Starts/day (limit ${a.boat.startsPerDay}) | **Total** | Total with a fixed ${a.fixedMin}-min window |`,
  );
  out("|---|---|---|---|---|---|---|---|---|");
  for (const r of m.rows) {
    const s = r.adaptive.fleetStartsDay;
    const flag =
      s > a.boat.startsPerDay ? " ⚠ over" : s > 0.8 * a.boat.startsPerDay ? " (>80%)" : "";
    out(
      `| ${r.users} | ${r.households} | ${r.adaptive.fleetHours.toFixed(0)} | ` +
        `${r.adaptive.browserHoursMonth.toFixed(0)} (${money(r.adaptive.browserCompute)}) | ${money(r.adaptive.compute)} | ` +
        `${money(r.adaptive.boat)} | ${s.toFixed(0)}${flag} | **${money(r.total)}** | ` +
        `${money(r.totalFixedWindow)} (${r.fixed.fleetStartsDay.toFixed(0)} starts/day) |`,
    );
  }
  const worst = Math.max(...m.rows.map((r) => r.adaptive.compute));
  out(
    `\nBox compute headroom inside the Boat plan at the busiest row: ${money(a.boat.planUsd - worst)}`,
  );
  out("\nYour own WhatsApp (ADR-0030): read-only sessions on the gateway, messages in Postgres\n");
  out(
    "| Users | Sessions | Gateway memory floor / plan / worst (MB) | Messages/day stored | Rows kept | Table size | Fits the server | KMS $/month (one data key per session) | Extra $/month | Box starts |",
  );
  out("|---|---|---|---|---|---|---|---|---|---|");
  const ownRow = (w, lead) =>
    out(
      `| ${lead} | ${w.sessions} | ${w.mem.floor.toFixed(0)} / ${w.mem.plan.toFixed(0)} / ${w.mem.worst.toFixed(0)} | ` +
        `${w.msgsDay.toLocaleString("en")} | ${w.rows.toLocaleString("en")} | ${w.storedMb.toFixed(0)} MB | ` +
        `${w.fits ? `yes (${w.headroomMb} MB free)` : "**no**"} | ${money(w.kmsUsd)} | ` +
        `${money(w.extraUsd)} | ${w.boxStarts} |`,
    );
  for (const w of m.ownWa) ownRow(w, w.users);
  out(
    "\nParents linking 2-3 phones each (any phone, no limit since 2026-10-22): each phone is one more socket\n",
  );
  out(
    "| Users, phones per linking parent | Sessions | Gateway memory floor / plan / worst (MB) | Messages/day stored | Rows kept | Table size | Fits the server | KMS $/month | Extra $/month | Box starts |",
  );
  out("|---|---|---|---|---|---|---|---|---|---|");
  for (const w of m.ownWaMulti) ownRow(w, `${w.users}, ${w.phones}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));

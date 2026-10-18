import { uuidv7 } from "@rift/core";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import {
  boxActivity,
  boxFleetUsage,
  boxForTurn,
  boxSignedIn,
  boxSizingSignals,
  claimBoxResize,
  ensureMyBox,
  getBox,
  idleBoxes,
  recordBoxStart,
  recordBoxStop,
  saveBox,
  saveBoxUsage,
  staleBoxes,
  touchBox,
} from "./boxes.js";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { boxes, boxStarts } from "./schema/index.js";
import { pgErrorOf } from "./test/fixtures.js";
import { seed, seedUser } from "./testing.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const ENVELOPE = '{"v":1,"k":"dev-local","w":"","i":"","c":"","t":""}';
const ensure = (userId: string) =>
  withUser(db, userId, (tx) =>
    ensureMyBox(tx, { id: uuidv7(), driver: "local", secretEnvelope: ENVELOPE }),
  );

const routine = (user: string, due: string): [string, unknown[]] => [
  `insert into app.routines (id, user_id, template_slug, template_version, name, time_zone, manifest, status, next_run_at)
   values (uuidv7(), $1, 'daily-summary', 1, 'Summary', 'Asia/Singapore', '{}'::jsonb, 'active', now() + $2::interval)`,
  [user, due],
];
const voiceNote = (c: string, state: string, mime = "audio/ogg"): [string, unknown[]] => [
  `insert into app.messages (id, conversation_id, direction, channel_message_id, sent_at, media)
   values (uuidv7(), $1, 'inbound', $2, now(), $3::jsonb)`,
  [c, uuidv7(), JSON.stringify([{ kind: "audio", mimeType: mime, state }])],
];

/** Reads as the superuser (the start log has no app-role path to read it). */
async function seedQuery(text: string, values: unknown[]): Promise<Record<string, unknown>[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** A household with the given members (the admin who made it, then the co-admin, then children). */
async function household(...members: string[]): Promise<string> {
  const id = uuidv7();
  await seed(adminUrl, [
    ["insert into app.households (id) values ($1)", [id]],
    ...members.map((m, i): [string, unknown[]] => [
      "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, $3)",
      [id, m, i === 0 ? "admin" : i === 1 ? "co_admin" : "child"],
    ]),
  ]);
  return id;
}

async function plan(
  owner: string,
  provider: "claude" | "codex",
  opts: { householdId?: string; shared?: boolean; status?: string } = {},
): Promise<void> {
  await seed(adminUrl, [
    [
      `insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household, signed_in_at)
       values ($1, $2, $3, $4, $5, $6, now())`,
      [
        uuidv7(),
        owner,
        opts.householdId ?? null,
        provider,
        opts.status ?? "connected",
        opts.shared ?? false,
      ],
    ],
  ]);
}

describe("household boxes (ADR-0016 §1a)", () => {
  it("gives every household one box, created on demand, shared by its members", async () => {
    const asha = await seedUser(adminUrl, "Asha");
    const ravi = await seedUser(adminUrl, "Ravi");
    const home = await household(asha, ravi);
    const a = await ensure(asha);
    const r = await ensure(ravi);
    expect(a.id).toBe(r.id);
    expect(a.householdId).toBe(home);
    expect(a.status).toBe("new");

    // Someone without a household gets one, and their own box.
    const solo = await seedUser(adminUrl, "Solo");
    const s = await ensure(solo);
    expect(s.id).not.toBe(a.id);
    expect(s.householdId).not.toBe(home);
  });

  it("records status, endpoint and last use through system paths", async () => {
    const meera = await seedUser(adminUrl, "Meera");
    const box = await ensure(meera);
    await withSystem(db, (tx) =>
      saveBox(tx, box.id, {
        status: "running",
        externalId: "local-1",
        endpoint: "http://127.0.0.1:4910",
        workspaceRoot: "/tmp/ws",
      }),
    );
    await withSystem(db, (tx) => saveBox(tx, box.id, { status: "stopped" }));
    const got = await withSystem(db, (tx) => getBox(tx, box.id));
    expect(got).toMatchObject({
      status: "stopped",
      externalId: "local-1",
      endpoint: "http://127.0.0.1:4910",
      workspaceRoot: "/tmp/ws",
    });

    await withSystem(db, (tx) => saveBox(tx, box.id, { status: "running" }));
    const future = new Date(Date.now() + 60_000);
    expect((await withSystem(db, (tx) => idleBoxes(tx, future))).map((b) => b.id)).toContain(
      box.id,
    );
    await withSystem(db, (tx) => touchBox(tx, box.id));
    const past = new Date(Date.now() - 60_000);
    expect((await withSystem(db, (tx) => idleBoxes(tx, past))).map((b) => b.id)).not.toContain(
      box.id,
    );
  });

  it("routes a turn to the member's own plan first, else the household's shared plan", async () => {
    const owner = await seedUser(adminUrl, "Kavya");
    const member = await seedUser(adminUrl, "Dev");
    const outsider = await seedUser(adminUrl, "Outsider");
    const home = await household(owner, member);
    await household(outsider);
    const box = await ensure(owner);
    await plan(owner, "claude", { householdId: home, shared: true });

    expect(await withUser(db, owner, (tx) => boxForTurn(tx, "claude"))).toEqual({
      accountUserId: owner,
      boxId: box.id,
    });
    // The member uses the owner's shared sign-in in the same household box.
    expect(await withUser(db, member, (tx) => boxForTurn(tx, "claude"))).toEqual({
      accountUserId: owner,
      boxId: box.id,
    });
    expect(await withUser(db, outsider, (tx) => boxForTurn(tx, "claude"))).toBeNull();
    expect(await withUser(db, member, (tx) => boxForTurn(tx, "codex"))).toBeNull();

    // The member's own plan wins over the shared one.
    await plan(member, "claude", { householdId: home });
    expect(await withUser(db, member, (tx) => boxForTurn(tx, "claude"))).toEqual({
      accountUserId: member,
      boxId: box.id,
    });
  });

  it("does not share a plan that isn't shared, and ignores signed-out plans", async () => {
    const owner = await seedUser(adminUrl, "Nila");
    const member = await seedUser(adminUrl, "Ishan");
    const home = await household(owner, member);
    await plan(owner, "codex", { householdId: home, shared: false });
    expect(await withUser(db, member, (tx) => boxForTurn(tx, "codex"))).toBeNull();
    // No box yet for the household: the sign-in is known, the box id is not.
    expect(await withUser(db, owner, (tx) => boxForTurn(tx, "codex"))).toEqual({
      accountUserId: owner,
      boxId: null,
    });

    const other = await seedUser(adminUrl, "Tara");
    await plan(other, "claude", { status: "signed_out" });
    expect(await withUser(db, other, (tx) => boxForTurn(tx, "claude"))).toBeNull();
  });

  it("knows which boxes hold a sign-in and wakes only those when stale", async () => {
    const signed = await seedUser(adminUrl, "Signed");
    const empty = await seedUser(adminUrl, "Empty");
    await household(signed);
    await household(empty);
    const a = await ensure(signed);
    const b = await ensure(empty);
    await plan(signed, "claude");
    for (const id of [a.id, b.id])
      await withSystem(db, (tx) => saveBox(tx, id, { status: "stopped" }));
    expect(await withSystem(db, (tx) => boxSignedIn(tx, a.id))).toBe(true);
    expect(await withSystem(db, (tx) => boxSignedIn(tx, b.id))).toBe(false);
    // The sweep returns the 20 longest unused: oldest first, so other files' boxes can't crowd
    // these out.
    await seed(adminUrl, [
      ["update app.boxes set last_used_at = '2000-01-01' where id = any($1)", [[a.id, b.id]]],
    ]);
    const stale = await withSystem(db, (tx) => staleBoxes(tx, new Date(Date.now() + 60_000)));
    expect(stale.map((s) => s.id)).toContain(a.id);
    expect(stale.map((s) => s.id)).not.toContain(b.id);
  });

  it("counts the household's work for sizing, records starts and usage, rate-limits resizes", async () => {
    const mum = await seedUser(adminUrl, "Mum");
    const kid = await seedUser(adminUrl, "Kid");
    const home = await household(mum, kid);
    const box = await ensure(mum);
    await plan(mum, "claude", { householdId: home });
    await plan(kid, "codex", { householdId: home });
    const outsider = await seedUser(adminUrl, "Elsewhere");
    await household(outsider);
    await plan(outsider, "claude");

    const conv = uuidv7();
    const otherConv = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
        [conv, `chat-${conv}`, kid],
      ],
      [
        "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
        [otherConv, `chat-${otherConv}`, outsider],
      ],
      [
        "insert into app.turns (id, user_id, conversation_id, status) values (uuidv7(), $1, $2, 'running')",
        [kid, conv],
      ],
      [
        "insert into app.turns (id, user_id, conversation_id, status) values (uuidv7(), $1, $2, 'completed')",
        [kid, conv],
      ],
      [
        "insert into app.turns (id, user_id, conversation_id, status) values (uuidv7(), $1, $2, 'running')",
        [outsider, otherConv],
      ],
      routine(mum, "5 minutes"),
      routine(mum, "3 hours"),
      routine(outsider, "1 minute"),
      voiceNote(conv, "pending"),
      voiceNote(conv, "saved"),
      voiceNote(conv, "pending", "image/jpeg"),
      voiceNote(otherConv, "pending"),
    ]);

    const horizon = new Date(Date.now() + 15 * 60_000);
    expect(await withSystem(db, (tx) => boxSizingSignals(tx, box.id, horizon))).toEqual({
      signedInMembers: 2,
      activeTurns: 1,
      routinesDue: 1,
      pendingTranscriptions: 1,
    });

    await withSystem(db, (tx) =>
      recordBoxStart(tx, box.id, {
        driver: "boat",
        class: "standard",
        reason: "transcription",
        resize: false,
      }),
    );
    const at = new Date("2026-10-18T03:00:00Z");
    await withSystem(db, (tx) =>
      saveBoxUsage(tx, box.id, {
        class: "standard",
        peakBytes: 5 * 1024 ** 3,
        oomKills: 1,
        oomStreak: 1,
        at,
      }),
    );
    expect(await withSystem(db, (tx) => getBox(tx, box.id))).toMatchObject({
      sizeClass: "standard",
      resizedAt: null,
      usage: { class: "standard", peakBytes: 5 * 1024 ** 3, oomKills: 1, oomStreak: 1, at },
    });
    const starts = await seedQuery(
      "select driver, size_class, reason, resize from app.box_starts where box_id = $1",
      [box.id],
    );
    expect(starts).toEqual([
      { driver: "boat", size_class: "standard", reason: "transcription", resize: false },
    ]);

    const before = new Date(Date.now() - 10 * 60_000);
    expect(await withSystem(db, (tx) => claimBoxResize(tx, box.id, before))).toBe(true);
    expect(await withSystem(db, (tx) => claimBoxResize(tx, box.id, before))).toBe(false);
    expect((await withSystem(db, (tx) => getBox(tx, box.id)))?.resizedAt).toBeInstanceOf(Date);
    // The start log is system-only too.
    expect(await pgErrorOf(withUser(db, mum, (tx) => tx.select().from(boxStarts)))).toMatch(
      /permission denied/,
    );
  });

  it("counts a household's turns by local hour for the warm window", async () => {
    const dad = await seedUser(adminUrl, "Dad");
    const teen = await seedUser(adminUrl, "Teen");
    await household(dad, teen);
    const box = await ensure(dad);
    const conv = uuidv7();
    const turnAt = (at: string): [string, unknown[]] => [
      "insert into app.turns (id, user_id, conversation_id, status, created_at) values (uuidv7(), $1, $2, 'completed', $3)",
      [teen, conv, at],
    ];
    await seed(adminUrl, [
      ["update app.users set time_zone = 'Asia/Kolkata' where id = $1", [dad]],
      [
        "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
        [conv, `chat-${conv}`, teen],
      ],
      turnAt("2026-10-16T13:45:00Z"), // 19:15 in India
      turnAt("2026-10-17T13:50:00Z"),
      turnAt("2026-10-17T14:20:00Z"), // 19:50
      turnAt("2026-10-18T02:00:00Z"), // 07:30
      turnAt("2026-09-01T02:00:00Z"), // before the lookback
      [
        "insert into app.turns (id, user_id, conversation_id, status) values (uuidv7(), $1, $2, 'running')",
        [teen, conv],
      ],
    ]);
    const a = await withSystem(db, (tx) =>
      boxActivity(tx, box.id, new Date("2026-10-01T00:00:00Z"), new Date(Date.now() - 20 * 60_000)),
    );
    expect(a?.timeZone).toBe("Asia/Kolkata");
    expect(a?.turnsByHour).toHaveLength(24);
    // The running turn is from now: it adds to 19:00 too when the test runs at 19:xx in India.
    const nowHour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(new Date()),
    );
    expect(a?.turnsByHour[19]).toBe(nowHour === 19 ? 4 : 3);
    expect(a?.turnsByHour.reduce((s, n) => s + n, 0)).toBe(5);
    expect(a?.recentTurns).toBe(1);
  });

  it("meters awake hours per class and closes runs on stop, one row per racing start", async () => {
    const owner = await seedUser(adminUrl, "Meter");
    await household(owner);
    const box = await ensure(owner);
    const since = new Date("2001-03-01T00:00:00Z");
    const usage = () =>
      withSystem(db, (tx) =>
        boxFleetUsage(tx, since, new Date(Date.now() - 86_400_000), 30 * 60_000),
      );
    const before = await usage();
    const run = (start: string, stop: string | null, cls: string): [string, unknown[]] => [
      "insert into app.box_starts (id, box_id, driver, size_class, reason, started_at, stopped_at) values (uuidv7(), $1, 'boat', $2, 'chat', $3, $4)",
      [box.id, cls, start, stop],
    ];
    await seed(adminUrl, [
      run("2001-03-02T10:00:00Z", "2001-03-02T10:30:00Z", "small"), // 0.5 h
      run("2001-03-02T11:00:00Z", null, "standard"), // left open, not the latest: 0.5 h at most
      run("2001-03-02T12:00:00Z", "2001-03-02T12:15:00Z", "small"), // 0.25 h
    ]);
    const after = await usage();
    expect(after.hoursByClass.small - before.hoursByClass.small).toBeCloseTo(0.75, 2);
    expect(after.hoursByClass.standard - before.hoursByClass.standard).toBeCloseTo(0.5, 2);

    const start = { driver: "boat", class: "small" as const, reason: "chat", resize: false };
    await withSystem(db, (tx) => recordBoxStart(tx, box.id, start));
    // The gateway's wake and the worker's turn both resumed it: still one run.
    await withSystem(db, (tx) => recordBoxStart(tx, box.id, start));
    await withSystem(db, (tx) => recordBoxStop(tx, box.id));
    await withSystem(db, (tx) => recordBoxStart(tx, box.id, start));
    const rows = await seedQuery(
      "select stopped_at is not null as stopped from app.box_starts where box_id = $1 and started_at > now() - interval '1 hour' order by started_at",
      [box.id],
    );
    expect(rows).toEqual([{ stopped: true }, { stopped: false }]);
    expect((await usage()).starts).toBeGreaterThanOrEqual(before.starts + 2);
  });

  it("is not readable or writable by the app role directly", async () => {
    const someone = await seedUser(adminUrl, "Direct");
    expect(await pgErrorOf(withUser(db, someone, (tx) => tx.select().from(boxes)))).toMatch(
      /permission denied/,
    );
    expect(
      await pgErrorOf(
        withSystem(db, (tx) =>
          tx.insert(boxes).values({
            id: uuidv7(),
            householdId: uuidv7(),
            driver: "local",
            secretEnvelope: ENVELOPE,
          }),
        ),
      ),
    ).toMatch(/permission denied/);
  });
});

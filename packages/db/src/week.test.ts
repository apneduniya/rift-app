import { uuidv7 } from "@rift/core";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { accountItemCount, forgetAccountData, repointWeekConnection } from "./account-data.js";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { FamilyError } from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import { claimRolledBack, pgErrorOf, seed, seedUser } from "./test/fixtures.js";
import {
  answerWeekHandover,
  askWeekHandover,
  beginHandoverSync,
  dueHandoverSyncs,
  dueWeekRefreshes,
  handoverSynced,
  handoverSyncInfo,
  myWeekAsks,
  makeWeekItemPrivate,
  noteOtieEvent,
  openWeek,
  openWeekHandover,
  requestWeekRefresh,
  storeWeekAccount,
  weekColourDone,
  weekColoursDue,
  type WeekEventInput,
  weekItems,
  weekLastSeen,
  weekMemberReachable,
  weekOpenAsks,
  weekPrivateNotice,
  weekRefreshed,
  weekSources,
} from "./week.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const HOUR = 3_600_000;
const base = new Date(Date.now() + 2 * 24 * HOUR);
base.setUTCMinutes(0, 0, 0);
const at = (h: number) => new Date(base.getTime() + h * HOUR);
const FROM = new Date(Date.now() - 24 * HOUR);
const TO = new Date(Date.now() + 8 * 24 * HOUR);

const event = (id: string, title: string, start: number, end: number): WeekEventInput => ({
  id,
  title,
  location: "Pool",
  startsAt: at(start),
  endsAt: at(end),
  allDay: false,
});

async function member(household: string, name: string, role: string, colour: string) {
  const user = await seedUser(adminUrl, name);
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, $4, $5)",
      [uuidv7(), household, user, role, colour],
    ],
  ]);
  return user;
}

/** A calendar connection; `email` null = its address isn't known yet. Returns its id. */
async function account(
  user: string,
  email: string | null,
  sharing: "family_items" | "busy_free",
): Promise<string> {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
       values ($1, $2, 'composio', $3, $4, 'googlecalendar', $3, $5, '{}')`,
      [id, user, `ca_${uuidv7()}`, email, sharing],
    ],
  ]);
  return id;
}

async function chat(user: string): Promise<string> {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id, last_message_at) values ($1, 'whatsapp', $2, $3, now())",
      [id, `+9991${Math.floor(Math.random() * 1e8)}`, user],
    ],
  ]);
  return id;
}

async function query<T = Record<string, unknown>>(text: string, values: unknown[]): Promise<T[]> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}

const memberId = async (user: string) =>
  (
    await query<{ id: string }>("select id from app.household_members where user_id = $1", [user])
  )[0]?.id ?? "";

/** An approval card of `user`'s, in `state` (the toolhost acts on `approved` ones). */
async function approval(
  user: string,
  state: "pending" | "approved",
  tool = "family_week_ask_handover",
): Promise<string> {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.approval_requests (id, user_id, capability, tool, action_hash, preview, state, expires_at)
       values ($1, $2, 'whatsapp.send', $3, 'h', '{}', $4, now() + interval '1 day')`,
      [id, user, tool, state],
    ],
  ]);
  return id;
}

/** Maya (admin, family items), Arjun (co-admin, work calendar busy/free), Ethan (a profile). */
async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  await seed(adminUrl, [
    ["update app.household_members set colour = 'coral' where user_id = $1", [maya]],
  ]);
  const arjun = await member(household, "Arjun", "co_admin", "sky");
  const ethan = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [ethan, household],
    ],
  ]);
  const tag = uuidv7().slice(-8);
  const mayaMail = `maya.${tag}@example.com`;
  const arjunWork = `arjun.${tag}@work.example.com`;
  await account(maya, mayaMail, "family_items");
  await account(arjun, arjunWork, "busy_free");
  return {
    household,
    maya,
    arjun,
    ethan,
    mayaMail,
    arjunWork,
    mayaMember: await memberId(maya),
    arjunMember: await memberId(arjun),
  };
}

const store = (
  user: string,
  acct: string,
  events: WeekEventInput[],
  ok = true,
  connectionId: string | null = null,
) =>
  withUser(db, user, (tx) =>
    storeWeekAccount(tx, {
      toolkit: "googlecalendar",
      account: acct,
      connectionId,
      from: FROM,
      to: TO,
      ok,
      events,
    }),
  );
const read = (user: string) => withUser(db, user, (tx) => weekItems(tx, FROM, TO));

async function familyError(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    if (e instanceof FamilyError) return e.reason;
    throw e;
  }
  throw new Error("expected a FamilyError");
}

/** Maya gives her swim pickup to Arjun; he says yes; it moves to his busy/free calendar. */
async function handedToArjun() {
  const f = await family();
  await chat(f.maya);
  await chat(f.arjun);
  await store(f.maya, f.mayaMail, [event("m1", "Swim pickup, Aarav", 8, 9)]);
  const [item] = await read(f.maya);
  if (!item) throw new Error("no item");
  const handoverId = uuidv7();
  expect(
    await withUser(db, f.maya, (tx) =>
      askWeekHandover(tx, {
        id: handoverId,
        itemId: item.id,
        toMemberId: f.arjunMember,
        outboxId: uuidv7(),
        payload: {},
        approvalId: null,
      }),
    ),
  ).toBe("asked");
  expect(
    await withSystem(db, (tx) =>
      answerWeekHandover(tx, {
        userId: f.arjun,
        handoverId,
        yes: true,
        outboxId: uuidv7(),
        payload: {},
      }),
    ),
  ).toBe(true);
  expect(await withSystem(db, (tx) => beginHandoverSync(tx, handoverId))).toBe(true);
  // The new owner's only calendar is busy/free (the move picks it when there is no other).
  await withSystem(db, (tx) =>
    handoverSynced(tx, {
      handoverId,
      ok: true,
      moved: { toolkit: "googlecalendar", account: f.arjunWork, externalId: "n1" },
    }),
  );
  const arjunWeek = [
    event("n1", "Swim pickup, Aarav", 8, 9),
    event("a1", "Client call with Acme", 10, 11),
    // Same title, another event: matched by the event id, so it stays busy.
    event("a2", "Swim pickup, Aarav", 30, 31),
  ];
  await store(f.arjun, f.arjunWork, arjunWeek);
  return { ...f, item, arjunWeek };
}

/** Maya's number verified by her own link message: she has messaged Otie first. */
async function messaged(user: string) {
  const [c] = await query<{ number: string }>(
    "select external_chat_id as number from app.conversations where user_id = $1",
    [user],
  );
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), user, c?.number ?? ""],
    ],
  ]);
}
const toldRows = (item: string) =>
  query<{ user_id: string; payload: { text: string } }>(
    "select user_id, payload from app.outbox_messages where idempotency_key like $1",
    [`week-private:${item}:%`],
  );
const makePrivate = (user: string, item: string) =>
  withUser(db, user, async (tx) => {
    const notice = await weekPrivateNotice(tx, item);
    return {
      notice,
      outcome: await makeWeekItemPrivate(
        tx,
        item,
        notice ? { outboxId: uuidv7(), payload: { text: "made private" } } : null,
      ),
    };
  });

describe("Family Week (ADR-0022)", () => {
  it("shows family items to everyone; a busy/free account's titles only to its owner", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Swim pickup, Ethan", 8, 9)]);
    await store(f.arjun, f.arjunWork, [event("a1", "Client call with Acme", 8, 9)]);
    const kid = await member(f.household, "Aarav", "child", "teal");

    for (const viewer of [f.maya, f.arjun, kid]) {
      const items = await read(viewer);
      expect(items).toHaveLength(2);
      const swim = items.find((i) => i.sourceMemberId === f.mayaMember);
      const call = items.find((i) => i.sourceMemberId === f.arjunMember);
      // Children see parents' family items too.
      expect(swim).toMatchObject({
        title: "Swim pickup, Ethan",
        busy: false,
        location: "Pool",
        shared: true,
      });
      // Arjun sees his own work call (as Google or Outlook would); everyone else sees "busy".
      expect(call).toMatchObject(
        viewer === f.arjun
          ? { title: "Client call with Acme", location: "Pool", busy: false, shared: false }
          : { title: null, location: null, busy: true, shared: false },
      );
      // The address only on your own items.
      expect(swim?.account).toBe(viewer === f.maya ? f.mayaMail : null);
    }
  });

  it("shares a calendar with no known address, read under its stand-in label", async () => {
    const f = await family();
    const cal = await account(f.maya, null, "family_items");
    const standIn = `Google Calendar account ${cal.slice(-4)}`;
    await store(f.maya, standIn, [event("s1", "Swim", 8, 9)], true, cal);
    expect((await read(f.arjun))[0]).toMatchObject({ title: "Swim", busy: false, shared: true });
    await seed(adminUrl, [
      ["update app.connected_accounts set sharing = 'busy_free' where id = $1", [cal]],
    ]);
    expect((await read(f.arjun))[0]).toMatchObject({ title: null, busy: true, shared: false });
  });

  it("hides titles from the family as soon as an account switches to busy/free", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Dentist", 4, 5)]);
    await seed(adminUrl, [
      ["update app.connected_accounts set sharing = 'busy_free' where email = $1", [f.mayaMail]],
    ]);
    expect((await read(f.arjun))[0]).toMatchObject({ title: null, busy: true, shared: false });
    expect((await read(f.maya))[0]).toMatchObject({
      title: "Dentist",
      busy: false,
      shared: false,
    });
  });

  it("refuses people outside the family, and the tables are closed to the app role", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Swim", 8, 9)]);
    const outsider = await seedUser(adminUrl, "Olu");
    expect(await familyError(read(outsider))).toBe("not_allowed");
    // Someone in another family sees only their own (empty) week.
    const other = await seedUser(adminUrl, "Lin");
    await withUser(db, other, (tx) => ensureMyHousehold(tx));
    expect(await read(other)).toEqual([]);
    expect(
      await pgErrorOf(withUser(db, f.maya, (tx) => tx.execute("select * from app.week_items"))),
    ).toMatch(/permission denied/);
    expect(
      await pgErrorOf(
        withSystem(db, (tx) => tx.execute("select app_private.week_bump(gen_random_uuid())")),
      ),
    ).toMatch(/permission denied/);
  });

  it("keeps the last snapshot when a source fails, and removes only what a good read lost", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Swim", 8, 9), event("m2", "PTM", 30, 31)]);
    await store(f.maya, f.mayaMail, [], false);
    let items = await read(f.arjun);
    expect(items.filter((i) => !i.removedAt)).toHaveLength(2);
    expect(items.every((i) => i.stale)).toBe(true);
    const sources = await withUser(db, f.arjun, (tx) => weekSources(tx));
    expect(sources[0]).toMatchObject({ mine: false, account: null });
    expect(sources[0]?.lastErrorAt).not.toBeNull();

    await store(f.maya, f.mayaMail, [event("m1", "Swim", 8, 9)]);
    items = await read(f.arjun);
    expect(items.find((i) => i.title === "PTM")?.removedAt).not.toBeNull();
    expect(items.find((i) => i.title === "Swim")).toMatchObject({ removedAt: null, stale: false });
  });

  it("changes owners only through handovers; parents give child profiles items directly", async () => {
    const f = await family();
    const kid = await member(f.household, "Aarav", "child", "teal");
    await chat(kid);
    await store(f.maya, f.mayaMail, [event("m1", "Swim class", 8, 9)]);
    const [item] = await read(f.maya);
    if (!item) throw new Error("no item");
    expect(item.ownerMemberId).toBe(f.mayaMember);
    const ask = (user: string, to: string, itemId = item.id) =>
      withUser(db, user, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId,
          toMemberId: to,
          outboxId: uuidv7(),
          payload: { text: "x" },
        }),
      );
    // A child can't give away someone else's item.
    expect(await ask(kid, f.ethan)).toBe("not_allowed");
    expect(await ask(f.arjun, f.ethan)).toBe("assigned");
    const [after] = await read(kid);
    expect(after).toMatchObject({ ownerMemberId: f.ethan, previousOwnerMemberId: f.mayaMember });
    // Taking a profile's item: a parent does it directly; a child can't (there's nobody to ask).
    expect(await ask(kid, await memberId(kid))).toBe("not_allowed");
    expect(await ask(f.maya, f.mayaMember)).toBe("assigned");
    // Busy blocks have no owner to change, not even for the account's owner.
    await store(f.arjun, f.arjunWork, [event("a1", "Board", 2, 3)]);
    const busy = (await read(f.maya)).find((i) => i.busy);
    expect(await ask(f.maya, f.ethan, busy?.id ?? "")).toBe("busy_item");
    expect(await ask(f.arjun, f.ethan, busy?.id ?? "")).toBe("busy_item");
    // The direct setter and the ask without an approval argument are gone.
    expect(
      await pgErrorOf(
        withUser(db, f.maya, (tx) =>
          tx.execute(`select app_private.week_set_owner('${item.id}', '${f.ethan}')`),
        ),
      ),
    ).toMatch(/does not exist/);
    expect(
      await pgErrorOf(
        withUser(db, f.maya, (tx) =>
          tx.execute(
            `select app_private.week_ask_handover(gen_random_uuid(), '${item.id}', '${f.ethan}', gen_random_uuid(), '{}'::jsonb)`,
          ),
        ),
      ),
    ).toMatch(/does not exist/);
  });

  it("asks the owner when someone takes an item themselves", async () => {
    const f = await family();
    const kid = await member(f.household, "Aarav", "child", "teal");
    const mayaChat = await chat(f.maya);
    await chat(kid);
    await store(f.maya, f.mayaMail, [event("m1", "Swim pickup, Ethan", 8, 9)]);
    const [item] = await read(f.maya);
    if (!item) throw new Error("no item");
    const handoverId = uuidv7();
    const outboxId = uuidv7();
    // Anyone in the family may ask; the owner decides in her own chat.
    expect(
      await withUser(db, kid, async (tx) =>
        askWeekHandover(tx, {
          id: handoverId,
          itemId: item.id,
          toMemberId: await memberId(kid),
          outboxId,
          payload: { text: "Aarav asks to take it" },
        }),
      ),
    ).toBe("asked");
    expect(
      await query("select user_id, conversation_id from app.outbox_messages where id = $1", [
        outboxId,
      ]),
    ).toEqual([{ user_id: f.maya, conversation_id: mayaChat }]);
    expect(await withSystem(db, (tx) => openWeekHandover(tx, kid))).toBeNull();
    expect(await withSystem(db, (tx) => openWeekHandover(tx, f.maya))).toMatchObject({
      id: handoverId,
      take: true,
      toName: "Aarav",
      askerName: "Aarav",
      title: "Swim pickup, Ethan",
    });
    // Only Maya can answer it.
    const answer = (user: string) =>
      withSystem(db, (tx) =>
        answerWeekHandover(tx, {
          userId: user,
          handoverId,
          yes: true,
          outboxId: uuidv7(),
          payload: { text: "Maya gave it to you" },
        }),
      );
    expect(await answer(kid)).toBe(false);
    expect(await answer(f.maya)).toBe(true);
    expect((await read(f.maya))[0]?.ownerMemberId).toBe(await memberId(kid));
    // It moves from Maya's calendar to Aarav's: queued for the toolhost. The asker's approval
    // can't cover Maya's calendar, but her own yes ("Give it") does: recorded as her approval
    // answered in chat, with the event as it was at her answer (Adarsh, 2026-10-18).
    expect(await claimRolledBack(db, (tx) => dueHandoverSyncs(tx, 1000))).toContain(handoverId);
    await withSystem(db, (tx) => beginHandoverSync(tx, handoverId));
    const info = await withSystem(db, (tx) => handoverSyncInfo(tx, handoverId));
    expect(info).toMatchObject({
      newUserId: kid,
      sourceUserId: f.maya,
      approvalId: null,
      answerApprovalId: expect.any(String),
      remove: { userId: f.maya, toolkit: "googlecalendar", account: f.mayaMail, externalId: "m1" },
    });
    expect(
      await query(
        "select user_id, tool, capability, state, decided_via from app.approval_requests where id = $1",
        [info?.answerApprovalId],
      ),
    ).toEqual([
      {
        user_id: f.maya,
        tool: "family_week_answer_handover",
        capability: "calendar.delete_own",
        state: "executed",
        decided_via: "chat",
      },
    ]);
  });

  it("lists open asks for Home and per item, and records a portal answer as the portal's", async () => {
    const f = await family();
    const kid = await member(f.household, "Aarav", "child", "teal");
    await chat(f.maya);
    await chat(kid);
    await store(f.maya, f.mayaMail, [event("p1", "Piano pickup", 8, 9)]);
    const [item] = await read(f.maya);
    if (!item) throw new Error("no item");
    const handoverId = uuidv7();
    await withUser(db, kid, async (tx) =>
      askWeekHandover(tx, {
        id: handoverId,
        itemId: item.id,
        toMemberId: await memberId(kid),
        outboxId: uuidv7(),
        payload: { text: "Aarav asks to take it" },
      }),
    );
    // Maya's yes is the one it waits for: on her Home, and on everyone's week.
    expect(await withUser(db, f.maya, (tx) => myWeekAsks(tx))).toEqual([
      expect.objectContaining({
        id: handoverId,
        itemId: item.id,
        title: "Piano pickup",
        take: true,
        toName: "Aarav",
        askerName: "Aarav",
      }),
    ]);
    expect(await withUser(db, kid, (tx) => myWeekAsks(tx))).toEqual([]);
    const asks = [
      {
        id: handoverId,
        itemId: item.id,
        toMemberId: await memberId(kid),
        answerMemberId: f.mayaMember,
        askerMemberId: await memberId(kid),
      },
    ];
    expect(await withUser(db, f.arjun, (tx) => weekOpenAsks(tx))).toEqual(asks);
    // Someone in another family sees none of it.
    const other = await seedUser(adminUrl, "Olu");
    await withUser(db, other, (tx) => ensureMyHousehold(tx));
    expect(await withUser(db, other, (tx) => weekOpenAsks(tx))).toEqual([]);
    expect(await withUser(db, other, (tx) => myWeekAsks(tx))).toEqual([]);

    // Answered on the portal: the approval her yes records says so.
    expect(
      await withSystem(db, (tx) =>
        answerWeekHandover(tx, {
          userId: f.maya,
          handoverId,
          yes: true,
          outboxId: uuidv7(),
          payload: { text: "Maya gave it to you" },
          via: "portal",
        }),
      ),
    ).toBe(true);
    expect(
      await query(
        "select a.decided_via from app.approval_requests a join app.week_handovers h on h.answer_approval_id = a.id where h.id = $1",
        [handoverId],
      ),
    ).toEqual([{ decided_via: "portal" }]);
    expect(await withUser(db, f.maya, (tx) => myWeekAsks(tx))).toEqual([]);
    expect(await withUser(db, f.arjun, (tx) => weekOpenAsks(tx))).toEqual([]);
  });

  it("peeks at the last look without recording one", async () => {
    const f = await family();
    expect(await withUser(db, f.arjun, (tx) => weekLastSeen(tx))).toBeNull();
    await withUser(db, f.arjun, (tx) => openWeek(tx));
    await seed(adminUrl, [
      [
        "update app.week_views set seen_at = now() - interval '1 hour', previous_seen_at = null where user_id = $1",
        [f.arjun],
      ],
    ]);
    const seen = await withUser(db, f.arjun, (tx) => weekLastSeen(tx));
    expect(Date.now() - (seen?.getTime() ?? 0)).toBeGreaterThan(50 * 60_000);
    expect(await withUser(db, f.arjun, (tx) => weekLastSeen(tx))).toEqual(seen);
    // Opening still compares with that look.
    expect(await withUser(db, f.arjun, (tx) => openWeek(tx))).toEqual(seen);
  });

  it("gives an ask's title only while the account is shared", async () => {
    const f = await family();
    await chat(f.arjun);
    await store(f.maya, f.mayaMail, [event("m1", "Dentist", 8, 9)]);
    const [item] = await read(f.maya);
    await withUser(db, f.maya, (tx) =>
      askWeekHandover(tx, {
        id: uuidv7(),
        itemId: item?.id ?? "",
        toMemberId: f.arjunMember,
        outboxId: uuidv7(),
        payload: { text: "x" },
      }),
    );
    expect((await withSystem(db, (tx) => openWeekHandover(tx, f.arjun)))?.title).toBe("Dentist");
    await seed(adminUrl, [
      ["update app.connected_accounts set sharing = 'busy_free' where email = $1", [f.mayaMail]],
    ]);
    expect((await withSystem(db, (tx) => openWeekHandover(tx, f.arjun)))?.title).toBeNull();
  });

  it("lists owner colours to write once per owner or colour change, never for busy/free", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Swim", 8, 9), event("m2", "PTM", 10, 11)]);
    await store(f.arjun, f.arjunWork, [event("a1", "Board", 2, 3)]);
    const due = () => withSystem(db, (tx) => weekColoursDue(tx, f.household, 50));
    // Implicitly owned (the calendar's own person): nothing to paint.
    expect(await due()).toEqual([]);
    const swim = (await read(f.maya)).find((i) => i.title === "Swim");
    if (!swim) throw new Error("no item");
    expect(
      await withUser(db, f.maya, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId: swim.id,
          toMemberId: f.ethan,
          outboxId: uuidv7(),
          payload: {},
        }),
      ),
    ).toBe("assigned");
    expect(await due()).toEqual([
      {
        itemId: swim.id,
        userId: f.maya,
        toolkit: "googlecalendar",
        account: f.mayaMail,
        externalId: "m1",
        colour: "gold",
        ownerName: "Ethan",
        conversationId: null,
      },
    ]);
    await withSystem(db, (tx) =>
      weekColourDone(tx, { itemId: swim.id, colour: "gold", note: null }),
    );
    expect(await due()).toEqual([]);
    // Ethan's colour changes: written again.
    await seed(adminUrl, [
      ["update app.household_members set colour = 'rose' where id = $1", [f.ethan]],
    ]);
    expect((await due()).map((d) => d.colour)).toEqual(["rose"]);
    // The account goes busy/free: nothing more is written to it.
    await seed(adminUrl, [
      ["update app.connected_accounts set sharing = 'busy_free' where email = $1", [f.mayaMail]],
    ]);
    expect(await due()).toEqual([]);
  });

  it("runs a handover round trip, and later refreshes keep one item", async () => {
    const f = await family();
    const arjunChat = await chat(f.arjun);
    await chat(f.maya);
    await store(f.maya, f.mayaMail, [event("m1", "Swim pickup, Ethan", 8, 9)]);
    const [item] = await read(f.maya);
    if (!item) throw new Error("no item");

    const handoverId = uuidv7();
    const outboxId = uuidv7();
    const approvalId = await approval(f.maya, "approved");
    const asked = await withUser(db, f.maya, (tx) =>
      askWeekHandover(tx, {
        id: handoverId,
        itemId: item.id,
        toMemberId: f.arjunMember,
        outboxId,
        payload: { text: "Maya asks: can you take Swim pickup?" },
        approvalId,
      }),
    );
    expect(asked).toBe("asked");
    const outbox = await query(
      "select user_id, conversation_id from app.outbox_messages where id = $1",
      [outboxId],
    );
    expect(outbox).toEqual([{ user_id: f.arjun, conversation_id: arjunChat }]);

    // Only Arjun has it open; Maya doesn't.
    expect(await withSystem(db, (tx) => openWeekHandover(tx, f.maya))).toBeNull();
    const open = await withSystem(db, (tx) => openWeekHandover(tx, f.arjun));
    expect(open).toMatchObject({ id: handoverId, title: "Swim pickup, Ethan", askerName: "Maya" });

    const told = uuidv7();
    expect(
      await withSystem(db, (tx) =>
        answerWeekHandover(tx, {
          userId: f.arjun,
          handoverId,
          yes: true,
          outboxId: told,
          payload: { text: "Arjun took it" },
        }),
      ),
    ).toBe(true);
    // A second yes changes nothing.
    expect(
      await withSystem(db, (tx) =>
        answerWeekHandover(tx, {
          userId: f.arjun,
          handoverId,
          yes: true,
          outboxId: uuidv7(),
          payload: {},
        }),
      ),
    ).toBe(false);
    expect(await query("select user_id from app.outbox_messages where id = $1", [told])).toEqual([
      { user_id: f.maya },
    ]);
    const [taken] = await read(f.maya);
    expect(taken).toMatchObject({
      ownerMemberId: f.arjunMember,
      previousOwnerMemberId: f.mayaMember,
    });

    // The calendar move: due once, then the item follows the new event.
    const [due, again] = await claimRolledBack(db, async (tx) => [
      await dueHandoverSyncs(tx, 1000),
      await dueHandoverSyncs(tx, 1000),
    ]);
    expect(due).toContain(handoverId);
    expect(again).not.toContain(handoverId);
    expect(await withSystem(db, (tx) => beginHandoverSync(tx, handoverId))).toBe(true);
    expect(await withSystem(db, (tx) => beginHandoverSync(tx, handoverId))).toBe(false);
    const info = await withSystem(db, (tx) => handoverSyncInfo(tx, handoverId));
    expect(info).toMatchObject({
      newUserId: f.arjun,
      sourceUserId: f.maya,
      externalId: "m1",
      askedBy: f.maya,
      approvalId,
      // Maya's yes covers removing exactly this event from her own calendar.
      remove: { userId: f.maya, toolkit: "googlecalendar", account: f.mayaMail, externalId: "m1" },
    });
    const arjunHome = `arjun.home.${uuidv7().slice(-6)}@example.com`;
    await account(f.arjun, arjunHome, "family_items");
    await withSystem(db, (tx) =>
      handoverSynced(tx, {
        handoverId,
        ok: true,
        moved: { toolkit: "googlecalendar", account: arjunHome, externalId: "n1" },
      }),
    );
    // Maya's old copy still there (its removal waits for her OK): suppressed. Arjun's new copy:
    // the same item, still "was Maya's".
    await store(f.maya, f.mayaMail, [event("m1", "Swim pickup, Ethan", 8, 9)]);
    await store(f.arjun, arjunHome, [event("n1", "Swim pickup, Ethan", 8, 9)]);
    const live = (await read(f.maya)).filter((i) => !i.removedAt);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({
      id: item.id,
      ownerMemberId: f.arjunMember,
      previousOwnerMemberId: f.mayaMember,
      sourceMemberId: f.arjunMember,
    });
  });

  it("binds the removal only to the asker's own approval being acted on, for her own event", async () => {
    const f = await family();
    await chat(f.arjun);
    await chat(f.maya);
    await store(f.maya, f.mayaMail, [event("m1", "Swim", 8, 9)]);
    const [item] = await read(f.maya);
    const binding = async (user: string, approvalId: string, to: string) => {
      const id = uuidv7();
      // Each case is a fresh ask (an open one for the same person would be reused).
      await seed(adminUrl, [
        ["update app.week_handovers set status = 'expired' where status = 'asked'", []],
      ]);
      await withUser(db, user, (tx) =>
        askWeekHandover(tx, {
          id,
          itemId: item?.id ?? "",
          toMemberId: to,
          outboxId: uuidv7(),
          payload: {},
          approvalId,
        }),
      );
      const [row] = await query(
        "select approval_id, remove_external_id from app.week_handovers where id = $1",
        [id],
      );
      return row;
    };
    // Someone else's approval, one not being acted on, or one for another tool: not counted.
    expect(await binding(f.maya, await approval(f.arjun, "approved"), f.arjunMember)).toEqual({
      approval_id: null,
      remove_external_id: null,
    });
    expect(await binding(f.maya, await approval(f.maya, "pending"), f.arjunMember)).toEqual({
      approval_id: null,
      remove_external_id: null,
    });
    expect(
      await binding(
        f.maya,
        await approval(f.maya, "approved", "calendar_delete_event"),
        f.arjunMember,
      ),
    ).toEqual({ approval_id: null, remove_external_id: null });
    // Arjun (a parent) gives an event on Maya's calendar to Aarav: his yes can't cover her calendar.
    const kid = await member(f.household, "Aarav", "child", "teal");
    await chat(kid);
    const his = await approval(f.arjun, "approved");
    expect(await binding(f.arjun, his, await memberId(kid))).toEqual({
      approval_id: his,
      remove_external_id: null,
    });
    const mine = await approval(f.maya, "approved");
    expect(await binding(f.maya, mine, f.arjunMember)).toEqual({
      approval_id: mine,
      remove_external_id: "m1",
    });
    // Asking the same person again while it's open (a double click) sends nothing new and keeps
    // the first ask and its approval.
    const again = uuidv7();
    expect(
      await withUser(db, f.maya, (tx) =>
        askWeekHandover(tx, {
          id: again,
          itemId: item?.id ?? "",
          toMemberId: f.arjunMember,
          outboxId: uuidv7(),
          payload: {},
          approvalId: null,
        }),
      ),
    ).toBe("asked");
    expect(await query("select id from app.week_handovers where id = $1", [again])).toEqual([]);
    expect(
      await query(
        "select approval_id from app.week_handovers where item_id = $1 and status = 'asked'",
        [item?.id],
      ),
    ).toEqual([{ approval_id: mine }]);
  });

  it("refuses handovers it can't deliver, and gives child profiles items directly", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Swim", 8, 9)]);
    const [item] = await read(f.maya);
    const ask = (to: string) =>
      withUser(db, f.maya, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId: item?.id ?? "",
          toMemberId: to,
          outboxId: uuidv7(),
          payload: { text: "x" },
        }),
      );
    expect(await ask(f.arjunMember)).toBe("no_chat");
    expect(await ask(f.mayaMember)).toBe("same_owner");
    expect(await ask(f.ethan)).toBe("assigned");
    expect((await read(f.arjun))[0]?.ownerMemberId).toBe(f.ethan);
    const outsider = await withUser(db, await seedUser(adminUrl, "Olu"), (tx) =>
      ensureMyHousehold(tx),
    );
    expect(outsider).toBeTruthy();
  });

  it("counts the link message as having messaged Otie, but nothing Otie wrote itself", async () => {
    const f = await family();
    const reachable = () => withUser(db, f.maya, (tx) => weekMemberReachable(tx, f.arjunMember));
    // Arjun's chat, opened when he linked (gw_open_chat), with no stored message.
    const conv = await chat(f.arjun);
    const [c] = await query<{ number: string }>(
      "select external_chat_id as number from app.conversations where id = $1",
      [conv],
    );
    const number = c?.number ?? "";
    // Only what Otie wrote: an outbound message and the "[connected: …]" note (no sender number).
    await seed(adminUrl, [
      [
        "insert into app.messages (id, conversation_id, direction, channel_message_id, text, sent_at) values ($1, $2, 'outbound', $3, 'hi', now())",
        [uuidv7(), conv, `out-${uuidv7()}`],
      ],
      [
        "insert into app.messages (id, conversation_id, direction, channel_message_id, sender_user_id, text, sent_at) values ($1, $2, 'inbound', $3, $4, '[connected: Gmail]', now())",
        [uuidv7(), conv, `rift:connected:${uuidv7()}`, f.arjun],
      ],
    ]);
    expect(await reachable()).toBe(false);
    // Another person's verified number in his chat is not his.
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), f.maya, number],
      ],
    ]);
    expect(await reachable()).toBe(false);
    // His own link message verified his number: he messaged Otie first.
    await seed(adminUrl, [
      [
        "update app.channel_identities set user_id = $1 where channel = 'whatsapp' and external_id = $2",
        [f.arjun, number],
      ],
    ]);
    expect(await reachable()).toBe(true);
  });

  it("marks events Otie added, with their source and owner", async () => {
    const f = await family();
    await withUser(db, f.maya, (tx) =>
      noteOtieEvent(tx, {
        toolkit: "googlecalendar",
        account: f.mayaMail,
        externalId: "v1",
        source: "Maya's voice note",
        ownerName: "Arjun",
      }),
    );
    await store(f.maya, f.mayaMail, [event("v1", "Book week costume", 50, 51)]);
    expect((await read(f.arjun))[0]).toMatchObject({
      otieSource: "Maya's voice note",
      ownerMemberId: f.arjunMember,
    });
  });

  it("shows what changed since the last look and refreshes when asked", async () => {
    const f = await family();
    expect(await withUser(db, f.arjun, (tx) => openWeek(tx))).toBeNull();
    await seed(adminUrl, [
      [
        "update app.week_views set seen_at = now() - interval '1 hour' where user_id = $1",
        [f.arjun],
      ],
    ]);
    const previous = await withUser(db, f.arjun, (tx) => openWeek(tx));
    expect(previous).not.toBeNull();

    await withUser(db, f.maya, (tx) => requestWeekRefresh(tx));
    const [due, again] = await claimRolledBack(db, async (tx) => [
      await dueWeekRefreshes(tx, 1000),
      await dueWeekRefreshes(tx, 1000),
    ]);
    expect(due).toContain(f.household);
    expect(again).not.toContain(f.household);
    await withSystem(db, (tx) => weekRefreshed(tx, f.household));
    const [page] = await query(
      "select refreshed_at is not null as done, refresh_requested_at from app.live_pages where household_id = $1",
      [f.household],
    );
    expect(page).toEqual({ done: true, refresh_requested_at: null });
  });

  it("asks for a refresh when a calendar becomes usable, and keeps an ask made during a read", async () => {
    const f = await family();
    const asked = async () =>
      (
        await query<{ asked: boolean }>(
          "select refresh_requested_at is not null as asked from app.live_pages where household_id = $1 and kind = 'week'",
          [f.household],
        )
      )[0]?.asked ?? false;
    const done = () => withSystem(db, (tx) => weekRefreshed(tx, f.household));

    // family() connected two calendars: asked.
    expect(await asked()).toBe(true);
    await done();
    expect(await asked()).toBe(false);

    // A mailbox isn't a calendar.
    await seed(adminUrl, [
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, toolkit, external_account_id, scopes)
         values ($1, $2, 'composio', $3, 'gmail', $3, '{}')`,
        [uuidv7(), f.maya, `ca_${uuidv7()}`],
      ],
    ]);
    expect(await asked()).toBe(false);

    // A calendar that needed reconnecting comes back.
    const cal = await account(f.arjun, null, "busy_free");
    await done();
    await seed(adminUrl, [
      ["update app.connected_accounts set status = 'needs_reauth' where id = $1", [cal]],
    ]);
    expect(await asked()).toBe(false);
    await seed(adminUrl, [
      ["update app.connected_accounts set status = 'ok' where id = $1", [cal]],
    ]);
    expect(await asked()).toBe(true);
    await done();

    // Someone with a calendar joining asks too.
    const lena = await seedUser(adminUrl, "Lena");
    await account(lena, null, "busy_free");
    expect(await asked()).toBe(false);
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'child', 'teal')",
        [uuidv7(), f.household, lena],
      ],
    ]);
    expect(await asked()).toBe(true);
    await done();

    // An ask made while a read runs (claimed after the earlier ask) outlives that read.
    await seed(adminUrl, [
      [
        "update app.live_pages set refresh_requested_at = now() - interval '30 seconds', refresh_claimed_at = now() - interval '10 seconds' where household_id = $1 and kind = 'week'",
        [f.household],
      ],
    ]);
    await withUser(db, f.maya, (tx) => requestWeekRefresh(tx));
    await done();
    expect(await asked()).toBe(true);
  });

  it("keys a calendar on its connection: relabels when the address arrives, deletes by id", async () => {
    const f = await family();
    const cal = await account(f.maya, null, "family_items");
    const standIn = `Google Calendar account ${cal.slice(-4)}`;
    // Read before the address was known, under the stand-in; Otie added one of them.
    await withUser(db, f.maya, (tx) =>
      noteOtieEvent(tx, {
        toolkit: "googlecalendar",
        account: standIn,
        externalId: "s2",
        source: "chat",
        ownerName: "Arjun",
      }),
    );
    await store(
      f.maya,
      standIn,
      [event("s1", "Swim", 8, 9), event("s2", "Costume", 10, 11)],
      true,
      cal,
    );
    expect(await withUser(db, f.maya, (tx) => accountItemCount(tx, "maya@late.example.com"))).toBe(
      0,
    );
    expect(
      await withUser(db, f.maya, (tx) => accountItemCount(tx, "maya@late.example.com", [cal])),
    ).toBe(2);

    // The address arrives; the next read is under it. Same events, no second copy, marks kept.
    await seed(adminUrl, [
      ["update app.connected_accounts set email = 'maya@late.example.com' where id = $1", [cal]],
    ]);
    await store(
      f.maya,
      "maya@late.example.com",
      [event("s1", "Swim", 8, 9), event("s2", "Costume", 10, 11)],
      true,
      cal,
    );
    const items = await read(f.maya);
    expect(items.map((i) => [i.title, i.account])).toEqual([
      ["Swim", "maya@late.example.com"],
      ["Costume", "maya@late.example.com"],
    ]);
    expect(items[1]).toMatchObject({ otieSource: "chat", ownerMemberId: f.arjunMember });
    expect((await withUser(db, f.maya, (tx) => weekSources(tx))).map((s) => s.account)).toEqual([
      "maya@late.example.com",
    ]);

    // Someone else's connection, or another app's, is refused.
    const other = await account(f.arjun, null, "busy_free");
    expect(await pgErrorOf(store(f.maya, "maya@late.example.com", [], true, other))).toMatch(
      /bad_source/,
    );
    expect(await withUser(db, f.maya, (tx) => repointWeekConnection(tx, [cal], other))).toBe(0);

    // Removing it by the connection deletes everything read from it.
    expect(
      await withUser(db, f.maya, (tx) => forgetAccountData(tx, "maya@late.example.com", [cal])),
    ).toBe(2);
    expect(await read(f.maya)).toEqual([]);
    expect(await withUser(db, f.maya, (tx) => weekSources(tx))).toEqual([]);
  });

  it("relabels a suppression with its connection, so a moved event stays moved", async () => {
    const f = await family();
    const cal = await account(f.maya, null, "family_items");
    const standIn = `Google Calendar account ${cal.slice(-4)}`;
    await store(f.maya, standIn, [event("k1", "Swim", 8, 9)], true, cal);
    // The event moved to someone else's calendar in a handover: its old copy is suppressed.
    await seed(adminUrl, [
      [
        "insert into app.week_suppressed (household_id, source_user_id, toolkit, account, external_id) values ($1, $2, 'googlecalendar', $3, 'k2')",
        [f.household, f.maya, standIn],
      ],
    ]);
    await store(
      f.maya,
      "maya@moved.example.com",
      [event("k1", "Swim", 8, 9), event("k2", "Piano", 10, 11)],
      true,
      cal,
    );
    expect((await read(f.maya)).map((i) => i.title)).toEqual(["Swim"]);
    const c = new pg.Client({ connectionString: adminUrl });
    await c.connect();
    try {
      const rows = await c.query(
        "select account from app.week_suppressed where source_user_id = $1",
        [f.maya],
      );
      expect(rows.rows).toEqual([{ account: "maya@moved.example.com" }]);
    } finally {
      await c.end();
    }
  });

  it("stores nothing for a connection removed while it was read", async () => {
    const f = await family();
    const cal = await account(f.maya, "maya@gone.example.com", "family_items");
    await seed(adminUrl, [["delete from app.connected_accounts where id = $1", [cal]]]);
    expect(
      await store(f.maya, "maya@gone.example.com", [event("g1", "Swim", 8, 9)], true, cal),
    ).toBe(null);
    expect(await store(f.maya, "maya@gone.example.com", [], false, cal)).toBe(null);
    expect(await read(f.maya)).toEqual([]);
    expect(await withUser(db, f.maya, (tx) => weekSources(tx))).toEqual([]);
  });
  // Live run 3, finding 1 (ADR-0022 amendment, Adarsh 2026-10-21): a handed-over event stays a
  // family item, even on a calendar that shares busy/free only.
  describe("family items", () => {
    it("shows a taken item in full to the family; the owner's other events stay busy", async () => {
      const f = await handedToArjun();
      const kid = await member(f.household, "Aarav", "child", "teal");
      for (const viewer of [f.maya, kid]) {
        const items = (await read(viewer)).filter((i) => !i.removedAt);
        const swim = items.find((i) => i.id === f.item.id);
        expect(swim).toMatchObject({
          title: "Swim pickup, Aarav",
          location: "Pool",
          busy: false,
          shared: true,
          familyItem: true,
          ownerMemberId: f.arjunMember,
          sourceMemberId: f.arjunMember,
        });
        const others = items.filter((i) => i.sourceMemberId === f.arjunMember && i !== swim);
        expect(others).toHaveLength(2);
        for (const o of others)
          expect(o).toMatchObject({ title: null, busy: true, shared: false, familyItem: false });
      }
      // Re-syncs keep it a family item, and a title change shows on the "changed" strip.
      await store(f.arjun, f.arjunWork, f.arjunWeek);
      const before = (await read(f.maya)).find((i) => i.id === f.item.id);
      await store(f.arjun, f.arjunWork, [
        event("n1", "Swim pickup, Aarav (lane 3)", 8, 9),
        ...f.arjunWeek.slice(1),
      ]);
      const after = (await read(f.maya)).find((i) => i.id === f.item.id);
      expect(after).toMatchObject({ title: "Swim pickup, Aarav (lane 3)", familyItem: true });
      expect(after?.changedAt.getTime()).toBeGreaterThan(before?.changedAt.getTime() ?? 0);
      // Outside the family: still nothing.
      const outsider = await seedUser(adminUrl, "Olu");
      expect(await familyError(read(outsider))).toBe("not_allowed");
      const other = await seedUser(adminUrl, "Lin");
      await withUser(db, other, (tx) => ensureMyHousehold(tx));
      expect(await read(other)).toEqual([]);
      expect(
        await pgErrorOf(
          withUser(db, f.arjun, (tx) => tx.execute("update app.week_items set family_item = true")),
        ),
      ).toMatch(/permission denied/);
      // Deleted on his calendar: removed as usual.
      await store(f.arjun, f.arjunWork, f.arjunWeek.slice(1));
      expect((await read(f.maya)).find((i) => i.id === f.item.id)?.removedAt).not.toBeNull();
    });

    it("hands it back from the busy/free calendar, title and covered removal included", async () => {
      const f = await handedToArjun();
      const back = uuidv7();
      const approvalId = await approval(f.arjun, "approved");
      expect(
        await withUser(db, f.arjun, (tx) =>
          askWeekHandover(tx, {
            id: back,
            itemId: f.item.id,
            toMemberId: f.mayaMember,
            outboxId: uuidv7(),
            payload: {},
            approvalId,
          }),
        ),
      ).toBe("asked");
      expect(await withSystem(db, (tx) => openWeekHandover(tx, f.maya))).toMatchObject({
        id: back,
        title: "Swim pickup, Aarav",
      });
      // Home's "Asked of you" names it too.
      expect(await withUser(db, f.maya, (tx) => myWeekAsks(tx))).toEqual([
        expect.objectContaining({ id: back, title: "Swim pickup, Aarav" }),
      ]);
      expect(
        await withSystem(db, (tx) =>
          answerWeekHandover(tx, {
            userId: f.maya,
            handoverId: back,
            yes: true,
            outboxId: uuidv7(),
            payload: {},
          }),
        ),
      ).toBe(true);
      expect(await withSystem(db, (tx) => beginHandoverSync(tx, back))).toBe(true);
      expect(await withSystem(db, (tx) => handoverSyncInfo(tx, back))).toMatchObject({
        title: "Swim pickup, Aarav",
        location: "Pool",
        sourceUserId: f.arjun,
        externalId: "n1",
        newUserId: f.maya,
        approvalId,
        remove: { userId: f.arjun, account: f.arjunWork, externalId: "n1" },
      });
      await withSystem(db, (tx) =>
        handoverSynced(tx, {
          handoverId: back,
          ok: true,
          moved: { toolkit: "googlecalendar", account: f.mayaMail, externalId: "m2" },
        }),
      );
      await store(f.maya, f.mayaMail, [event("m2", "Swim pickup, Aarav", 8, 9)]);
      await store(f.arjun, f.arjunWork, f.arjunWeek);
      const swim = (await read(f.arjun)).filter((i) => i.id === f.item.id);
      expect(swim).toEqual([
        expect.objectContaining({
          ownerMemberId: f.mayaMember,
          sourceMemberId: f.mayaMember,
          familyItem: true,
          shared: true,
        }),
      ]);
    });

    it('"Give it" from the busy/free calendar covers the removal like a shared one', async () => {
      const f = await handedToArjun();
      const take = uuidv7();
      expect(
        await withUser(db, f.maya, (tx) =>
          askWeekHandover(tx, {
            id: take,
            itemId: f.item.id,
            toMemberId: f.mayaMember,
            outboxId: uuidv7(),
            payload: {},
          }),
        ),
      ).toBe("asked");
      expect(await withSystem(db, (tx) => openWeekHandover(tx, f.arjun))).toMatchObject({
        id: take,
        take: true,
        title: "Swim pickup, Aarav",
      });
      await withSystem(db, (tx) =>
        answerWeekHandover(tx, {
          userId: f.arjun,
          handoverId: take,
          yes: true,
          outboxId: uuidv7(),
          payload: {},
        }),
      );
      expect(await withSystem(db, (tx) => beginHandoverSync(tx, take))).toBe(true);
      const info = await withSystem(db, (tx) => handoverSyncInfo(tx, take));
      expect(info?.answerApprovalId).toBeTruthy();
      expect(info?.remove).toMatchObject({ userId: f.arjun, externalId: "n1" });
    });

    it("lets only the calendar's owner make it private again", async () => {
      const f = await handedToArjun();
      const open = uuidv7();
      await withUser(db, f.maya, (tx) =>
        askWeekHandover(tx, {
          id: open,
          itemId: f.item.id,
          toMemberId: f.mayaMember,
          outboxId: uuidv7(),
          payload: {},
        }),
      );
      // Maya gave it, but it's on Arjun's calendar now.
      expect(await withUser(db, f.maya, (tx) => makeWeekItemPrivate(tx, f.item.id))).toBe(
        "not_found",
      );
      expect(await withUser(db, f.arjun, (tx) => makeWeekItemPrivate(tx, f.item.id))).toBe(
        "private",
      );
      expect(await withUser(db, f.arjun, (tx) => makeWeekItemPrivate(tx, f.item.id))).toBe(
        "not_family",
      );
      expect((await read(f.maya)).find((i) => i.id === f.item.id)).toMatchObject({
        title: null,
        busy: true,
        shared: false,
        familyItem: false,
      });
      expect((await read(f.arjun)).find((i) => i.id === f.item.id)).toMatchObject({
        title: "Swim pickup, Aarav",
        busy: false,
        shared: false,
      });
      // The open ask expired, and it can't be handed over again.
      expect(await withSystem(db, (tx) => openWeekHandover(tx, f.arjun))).toBeNull();
      expect(
        await withUser(db, f.maya, (tx) =>
          askWeekHandover(tx, {
            id: uuidv7(),
            itemId: f.item.id,
            toMemberId: f.mayaMember,
            outboxId: uuidv7(),
            payload: {},
          }),
        ),
      ).toBe("busy_item");
      // A later read keeps it private.
      await store(f.arjun, f.arjunWork, f.arjunWeek);
      expect((await read(f.maya)).find((i) => i.id === f.item.id)?.busy).toBe(true);
    });

    it("tells the previous owner once when it is made private (Adarsh, 2026-10-22)", async () => {
      const f = await handedToArjun();
      await messaged(f.maya);
      // Only the calendar's owner gets the wording; Maya (the previous owner) gets nothing.
      expect(await withUser(db, f.maya, (tx) => weekPrivateNotice(tx, f.item.id))).toBeNull();
      const first = await makePrivate(f.arjun, f.item.id);
      expect(first.outcome).toBe("private");
      expect(first.notice).toMatchObject({ title: "Swim pickup, Aarav", makerName: "Arjun" });
      expect(await toldRows(f.item.id)).toEqual([
        { user_id: f.maya, payload: { text: "made private" } },
      ]);
      // Already private: no second line, and no wording to send.
      const again = await makePrivate(f.arjun, f.item.id);
      expect(again).toEqual({ notice: null, outcome: "not_family" });
      expect(await toldRows(f.item.id)).toHaveLength(1);
    });

    it("never messages a previous owner who hasn't messaged Otie, or a profile", async () => {
      const f = await handedToArjun(); // Maya has a chat, but never wrote to Otie
      const silent = await makePrivate(f.arjun, f.item.id);
      expect(silent).toEqual({ notice: null, outcome: "private" });
      // Even if the caller sends a line anyway, the database checks again.
      const g = await handedToArjun();
      expect(
        await withUser(db, g.arjun, (tx) =>
          makeWeekItemPrivate(tx, g.item.id, { outboxId: uuidv7(), payload: { text: "x" } }),
        ),
      ).toBe("private");
      expect(await toldRows(f.item.id)).toEqual([]);
      expect(await toldRows(g.item.id)).toEqual([]);
      // A child profile had it before: it has no chat, so nobody is told.
      const h = await handedToArjun();
      await seed(adminUrl, [
        [
          "update app.week_items set previous_owner_member_id = $2 where id = $1",
          [h.item.id, h.ethan],
        ],
      ]);
      expect(await makePrivate(h.arjun, h.item.id)).toEqual({ notice: null, outcome: "private" });
      expect(await toldRows(h.item.id)).toEqual([]);
    });

    it("never writes the owner's colour onto a busy/free calendar (Adarsh, 2026-10-22)", async () => {
      const f = await handedToArjun();
      const due = await withSystem(db, (tx) => weekColoursDue(tx, f.household, 50));
      // The family item is Arjun's now, in full on the page, but its calendar is busy/free.
      expect((await read(f.maya)).find((i) => i.id === f.item.id)).toMatchObject({
        familyItem: true,
        ownerMemberId: f.arjunMember,
      });
      expect(due.map((d) => d.itemId)).not.toContain(f.item.id);
    });

    it("doesn't make events Otie adds family items (Adarsh, 2026-10-22)", async () => {
      const f = await family();
      await withUser(db, f.arjun, (tx) =>
        noteOtieEvent(tx, {
          toolkit: "googlecalendar",
          account: f.arjunWork,
          externalId: "o1",
          source: "Arjun's voice note",
          ownerName: "Maya",
        }),
      );
      await store(f.arjun, f.arjunWork, [event("o1", "Costume shopping", 50, 51)]);
      // Added for Maya on Arjun's busy/free calendar: Otie's mark and owner, still busy to her.
      expect((await read(f.maya))[0]).toMatchObject({
        otieSource: "Arjun's voice note",
        ownerMemberId: f.mayaMember,
        familyItem: false,
        busy: true,
        title: null,
      });
    });
  });
});

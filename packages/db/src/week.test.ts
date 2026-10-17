import { uuidv7 } from "@rift/core";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { FamilyError } from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";
import {
  answerWeekHandover,
  askWeekHandover,
  beginHandoverSync,
  dueHandoverSyncs,
  dueWeekRefreshes,
  handoverSynced,
  handoverSyncInfo,
  noteOtieEvent,
  openWeek,
  openWeekHandover,
  requestWeekRefresh,
  setWeekOwner,
  storeWeekAccount,
  type WeekEventInput,
  weekItems,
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

async function account(user: string, email: string, sharing: "family_items" | "busy_free") {
  await seed(adminUrl, [
    [
      `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
       values ($1, $2, 'composio', $3, $4, 'googlecalendar', $3, $5, '{}')`,
      [uuidv7(), user, `ca_${uuidv7()}`, email, sharing],
    ],
  ]);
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

const store = (user: string, acct: string, events: WeekEventInput[], ok = true) =>
  withUser(db, user, (tx) =>
    storeWeekAccount(tx, {
      toolkit: "googlecalendar",
      account: acct,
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

describe("Family Week (ADR-0022)", () => {
  it("shows family items to everyone and only 'busy' from busy/free accounts", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Swim pickup, Ethan", 8, 9)]);
    await store(f.arjun, f.arjunWork, [event("a1", "Client call with Acme", 8, 9)]);

    for (const viewer of [f.maya, f.arjun]) {
      const items = await read(viewer);
      expect(items).toHaveLength(2);
      const swim = items.find((i) => i.sourceMemberId === f.mayaMember);
      const call = items.find((i) => i.sourceMemberId === f.arjunMember);
      expect(swim).toMatchObject({ title: "Swim pickup, Ethan", busy: false, location: "Pool" });
      expect(call).toMatchObject({ title: null, location: null, busy: true });
      // The address only on your own items.
      expect(swim?.account).toBe(viewer === f.maya ? f.mayaMail : null);
    }
    // Never stored, not just hidden.
    const raw = await query(
      "select title, location from app.week_items where external_id = 'a1'",
      [],
    );
    expect(raw).toEqual([{ title: null, location: null }]);
  });

  it("hides titles as soon as an account switches to busy/free", async () => {
    const f = await family();
    await store(f.maya, f.mayaMail, [event("m1", "Dentist", 4, 5)]);
    await seed(adminUrl, [
      ["update app.connected_accounts set sharing = 'busy_free' where email = $1", [f.mayaMail]],
    ]);
    expect((await read(f.arjun))[0]).toMatchObject({ title: null, busy: true });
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

  it("changes owners: parents and the owner may, others may not; child profiles can own", async () => {
    const f = await family();
    const kid = await member(f.household, "Aarav", "child", "teal");
    await store(f.maya, f.mayaMail, [event("m1", "Swim class", 8, 9)]);
    const [item] = await read(f.maya);
    if (!item) throw new Error("no item");
    expect(item.ownerMemberId).toBe(f.mayaMember);
    expect(await familyError(withUser(db, kid, (tx) => setWeekOwner(tx, item.id, f.ethan)))).toBe(
      "not_allowed",
    );
    expect(await withUser(db, f.arjun, (tx) => setWeekOwner(tx, item.id, f.ethan))).toBe(true);
    const [after] = await read(kid);
    expect(after).toMatchObject({ ownerMemberId: f.ethan, previousOwnerMemberId: f.mayaMember });
    // Busy blocks have no owner to change.
    await store(f.arjun, f.arjunWork, [event("a1", "Board", 2, 3)]);
    const busy = (await read(f.maya)).find((i) => i.busy);
    expect(
      await familyError(withUser(db, f.maya, (tx) => setWeekOwner(tx, busy?.id ?? "", f.ethan))),
    ).toBe("busy_item");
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
    const asked = await withUser(db, f.maya, (tx) =>
      askWeekHandover(tx, {
        id: handoverId,
        itemId: item.id,
        toMemberId: f.arjunMember,
        outboxId,
        payload: { text: "Maya asks: can you take Swim pickup?" },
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
    const due = await withSystem(db, (tx) => dueHandoverSyncs(tx, 10));
    expect(due).toContain(handoverId);
    expect(await withSystem(db, (tx) => dueHandoverSyncs(tx, 10))).not.toContain(handoverId);
    expect(await withSystem(db, (tx) => beginHandoverSync(tx, handoverId))).toBe(true);
    expect(await withSystem(db, (tx) => beginHandoverSync(tx, handoverId))).toBe(false);
    const info = await withSystem(db, (tx) => handoverSyncInfo(tx, handoverId));
    expect(info).toMatchObject({ newUserId: f.arjun, sourceUserId: f.maya, externalId: "m1" });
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
    const due = await withSystem(db, (tx) => dueWeekRefreshes(tx, 100));
    expect(due).toContain(f.household);
    expect(await withSystem(db, (tx) => dueWeekRefreshes(tx, 100))).not.toContain(f.household);
    await withSystem(db, (tx) => weekRefreshed(tx, f.household));
    const [page] = await query(
      "select refreshed_at is not null as done, refresh_requested_at from app.live_pages where household_id = $1",
      [f.household],
    );
    expect(page).toEqual({ done: true, refresh_requested_at: null });
  });
});

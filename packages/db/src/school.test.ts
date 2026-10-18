import { uuidv7 } from "@rift/core";
import { afterAll, describe, expect, inject, it } from "vitest";
import { forgetSchoolMail, schoolMailItemCount } from "./account-data.js";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { FamilyError } from "./family.js";
import { ensureMyHousehold } from "./identity.js";
import {
  addSchoolFeed,
  dueSchoolRefreshes,
  fileSchoolItems,
  finishSchoolMail,
  noteSchoolMail,
  removeSchoolFeed,
  requestSchoolRefresh,
  type SchoolItemInput,
  schoolChildren,
  schoolFeeds,
  schoolItems,
  schoolMailParents,
  schoolMailSource,
  schoolRefreshed,
  schoolRefreshFeeds,
  schoolState,
  storeSchoolFeed,
} from "./school.js";
import { claimRolledBack, pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const ENVELOPE = '{"v":1,"k":"dev","w":"x","i":"y","c":"z","t":"t"}';
const hash = () => uuidv7().replaceAll("-", "").padEnd(64, "0").slice(0, 64);
const soon = (days: number) => new Date(Date.now() + days * 86_400_000);

/** Maya (admin), Arjun (co-admin), Aarav (child with a phone), Ethan (a profile). */
async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const arjun = await seedUser(adminUrl, "Arjun");
  const aaravUser = await seedUser(adminUrl, "Aarav");
  const aarav = uuidv7();
  const ethan = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'co_admin', 'sky')",
      [uuidv7(), household, arjun],
    ],
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'child', 'sage')",
      [aarav, household, aaravUser],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [ethan, household],
    ],
  ]);
  return { household, maya, arjun, aaravUser, aarav, ethan };
}

const essay: SchoolItemInput = {
  externalId: "essay",
  kind: "assignment",
  title: "English essay",
  dueAt: soon(3),
  status: "due",
};

const notAllowed = (run: Promise<unknown>) =>
  expect(run).rejects.toEqual(new FamilyError("not_allowed"));

const names = (rows: { memberId: string }[]) => rows.map((r) => r.memberId);
const mail = (id: string) => ({
  toolkit: "gmail" as const,
  account: "maya@example.com",
  messageId: id,
  label: "Google Classroom email",
  link: `https://mail.google.com/mail/u/0/#all/${id}`,
  receivedAt: new Date(),
});

/** A Gmail connection whose address isn't known yet. Returns its id. */
async function gmailConnection(user: string): Promise<string> {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.connected_accounts (id, user_id, provider, provider_account_id, toolkit, external_account_id, sharing, scopes)
       values ($1, $2, 'composio', $3, 'gmail', $3, 'family_items', '{}')`,
      [id, user, `ca_${uuidv7()}`],
    ],
  ]);
  return id;
}

describe("School page access (ADR-0024)", () => {
  it("parents see every child; a child only themself; an outsider nothing", async () => {
    const f = await family();
    expect(names(await withUser(db, f.maya, schoolChildren))).toEqual([f.aarav, f.ethan]);
    expect(names(await withUser(db, f.arjun, schoolChildren))).toEqual([f.aarav, f.ethan]);
    const own = await withUser(db, f.aaravUser, schoolChildren);
    expect(own).toMatchObject([{ memberId: f.aarav, me: true }]);

    await withUser(db, f.maya, (tx) =>
      fileSchoolItems(tx, {
        childMemberId: f.ethan,
        sourceKind: "chat",
        sourceId: uuidv7(),
        label: "Photo in chat",
        link: null,
        items: [essay],
      }),
    );
    await notAllowed(withUser(db, f.aaravUser, (tx) => schoolItems(tx, f.ethan)));
    expect(await withUser(db, f.maya, (tx) => schoolItems(tx, f.ethan))).toHaveLength(1);

    const other = await family();
    await notAllowed(withUser(db, other.maya, (tx) => schoolItems(tx, f.ethan)));
    expect(await withUser(db, other.maya, schoolChildren)).toHaveLength(2);
    const loner = await seedUser(adminUrl, "Loner");
    await notAllowed(withUser(db, loner, (tx) => schoolItems(tx, f.aarav)));
  });

  it("keeps the tables out of the app role's reach", async () => {
    const f = await family();
    for (const table of ["school_feeds", "school_items", "school_mail_seen"])
      expect(
        await pgErrorOf(withUser(db, f.maya, (tx) => tx.execute(`select * from app.${table}`))),
      ).toMatch(/permission denied/);
    expect(
      await pgErrorOf(
        withUser(db, f.maya, (tx) =>
          tx.execute("select app_private.school_child(gen_random_uuid())"),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it("lets a child file items only for themself, and only from their own chat", async () => {
    const f = await family();
    const chat = (child: string, kind: "chat" | "mail") =>
      withUser(db, f.aaravUser, (tx) =>
        fileSchoolItems(tx, {
          childMemberId: child,
          sourceKind: kind,
          sourceId: uuidv7(),
          label: "Photo in chat",
          link: null,
          items: [essay],
        }),
      );
    expect(await chat(f.aarav, "chat")).toBe(1);
    await notAllowed(chat(f.ethan, "chat"));
    await notAllowed(chat(f.aarav, "mail"));
  });

  it("shows an email's link only to the parent whose mailbox it is in", async () => {
    const f = await family();
    const run = uuidv7();
    await withUser(db, f.maya, async (tx) => {
      await noteSchoolMail(tx, run, [mail("abc")], 1);
      const source = await schoolMailSource(tx, run, "m1");
      // Only from an email this parent's run noted: a made-up source files nothing.
      const filing = (sourceId: string) =>
        fileSchoolItems(tx, {
          childMemberId: f.aarav,
          sourceKind: "mail",
          sourceId,
          label: "Google Classroom email",
          link: "https://mail.google.com/mail/u/0/#all/abc",
          items: [essay],
        });
      expect(await filing(uuidv7())).toBe(0);
      expect(await filing(source?.id ?? "")).toBe(1);
    });
    const [mine] = await withUser(db, f.maya, (tx) => schoolItems(tx, f.aarav));
    const [theirs] = await withUser(db, f.arjun, (tx) => schoolItems(tx, f.aarav));
    const [child] = await withUser(db, f.aaravUser, (tx) => schoolItems(tx, f.aarav));
    expect(mine).toMatchObject({
      sourceLink: "https://mail.google.com/mail/u/0/#all/abc",
      mine: true,
    });
    expect(theirs).toMatchObject({
      sourceLabel: "Google Classroom email",
      sourceLink: null,
      mine: false,
    });
    expect(child?.sourceLink).toBeNull();
  });
});

describe("calendar links", () => {
  it("are added and removed by parents only, never showing the URL", async () => {
    const f = await family();
    const id = uuidv7();
    const h = hash();
    const add = (user: string, feedId = id, urlHash = h) =>
      withUser(db, user, (tx) =>
        addSchoolFeed(tx, {
          id: feedId,
          childMemberId: f.aarav,
          envelope: ENVELOPE,
          urlHash,
          host: "Cal.Example.com",
        }),
      );
    await notAllowed(add(f.aaravUser));
    expect(await add(f.maya)).toBe("added");
    expect(await add(f.arjun, uuidv7())).toBe("exists");
    for (let n = 0; n < 4; n++) expect(await add(f.maya, uuidv7(), hash())).toBe("added");
    expect(await add(f.maya, uuidv7(), hash())).toBe("too_many");

    const feeds = await withUser(db, f.aaravUser, (tx) => schoolFeeds(tx, f.aarav));
    expect(feeds[0]).toMatchObject({ id, host: "cal.example.com" });
    expect(JSON.stringify(feeds)).not.toContain('"v":1');
    // Asking for fresh data happened with the add.
    expect((await withUser(db, f.maya, schoolState)).refreshRequestedAt).not.toBeNull();

    await withSystem(db, (tx) =>
      storeSchoolFeed(tx, { feedId: id, ok: true, items: [{ ...essay, externalId: `${id}|a` }] }),
    );
    expect(await withUser(db, f.maya, (tx) => schoolItems(tx, f.aarav))).toHaveLength(1);
    await notAllowed(withUser(db, f.aaravUser, (tx) => removeSchoolFeed(tx, id)));
    const other = await family();
    await notAllowed(withUser(db, other.aaravUser, (tx) => removeSchoolFeed(tx, id)));
    expect(await withUser(db, other.maya, (tx) => removeSchoolFeed(tx, id))).toBe(false);
    expect(await withUser(db, f.arjun, (tx) => removeSchoolFeed(tx, id))).toBe(true);
    expect(await withUser(db, f.maya, (tx) => schoolItems(tx, f.aarav))).toHaveLength(0);
  });

  it("stores reads: upserts, removes what's gone, keeps the last read when one fails", async () => {
    const f = await family();
    const id = uuidv7();
    await withUser(db, f.maya, (tx) =>
      addSchoolFeed(tx, {
        id,
        childMemberId: f.ethan,
        envelope: ENVELOPE,
        urlHash: hash(),
        host: "cal.example.com",
      }),
    );
    const feeds = await withSystem(db, (tx) => schoolRefreshFeeds(tx, f.household));
    expect(feeds).toMatchObject([{ id, childMemberId: f.ethan, envelope: ENVELOPE }]);

    const a = { ...essay, externalId: `${id}|a` };
    const b: SchoolItemInput = {
      externalId: `${id}|b`,
      kind: "test",
      title: "Maths WA2",
      dueAt: soon(5),
    };
    const store = (ok: boolean, items: SchoolItemInput[]) =>
      withSystem(db, (tx) =>
        storeSchoolFeed(tx, { feedId: id, ok, items, ...(ok ? {} : { error: "timeout" }) }),
      );
    expect(await store(true, [a, b])).toBe(2);
    expect(await store(true, [a, b])).toBe(0);
    expect(await store(true, [{ ...a, title: "English essay (draft)" }])).toBe(2);
    let items = await withUser(db, f.maya, (tx) => schoolItems(tx, f.ethan));
    expect(items.map((i) => [i.title, i.sourceLabel, i.stale])).toEqual([
      ["English essay (draft)", "cal.example.com calendar", false],
    ]);
    expect(await store(false, [])).toBe(0);
    items = await withUser(db, f.maya, (tx) => schoolItems(tx, f.ethan));
    expect(items).toMatchObject([{ title: "English essay (draft)", stale: true }]);
    const [feed] = await withUser(db, f.maya, (tx) => schoolFeeds(tx, f.ethan));
    expect(feed?.lastError).toBe("timeout");
  });
});

describe("refreshes", () => {
  it("claims families that asked, once, and clears the request when done", async () => {
    const f = await family();
    await withUser(db, f.aaravUser, requestSchoolRefresh);
    const [due, again] = await claimRolledBack(db, async (tx) => [
      await dueSchoolRefreshes(tx, 1000),
      await dueSchoolRefreshes(tx, 1000),
    ]);
    expect(due).toContain(f.household);
    expect(again).not.toContain(f.household);
    await withSystem(db, (tx) => schoolRefreshed(tx, f.household));
    const state = await withUser(db, f.maya, schoolState);
    expect(state.refreshedAt).not.toBeNull();
    expect(state.refreshRequestedAt).toBeNull();
    expect(await withSystem(db, (tx) => schoolMailParents(tx, f.household))).toHaveLength(2);
  });
});

describe("school mail runs", () => {
  it("reads each email once, retries an unfinished run up to three times", async () => {
    const f = await family();
    const run1 = uuidv7();
    const noted = await withUser(db, f.maya, (tx) =>
      noteSchoolMail(tx, run1, [mail("x1"), mail("x2"), mail("x3")], 2),
    );
    expect(noted.map((n) => [n.ref, n.messageId])).toEqual([
      ["m1", "x1"],
      ["m2", "x2"],
    ]);
    await notAllowed(
      withUser(db, f.aaravUser, (tx) => noteSchoolMail(tx, uuidv7(), [mail("y")], 5)),
    );
    const source = await withUser(db, f.maya, (tx) => schoolMailSource(tx, run1, "m2"));
    expect(source).toMatchObject({ label: "Google Classroom email" });
    expect(await withUser(db, f.arjun, (tx) => schoolMailSource(tx, run1, "m2"))).toBeNull();

    // Run 1 failed: x1, x2 are tried again (with x3), then finished.
    await withUser(db, f.maya, (tx) => finishSchoolMail(tx, run1, false));
    const run2 = uuidv7();
    const again = await withUser(db, f.maya, (tx) =>
      noteSchoolMail(tx, run2, [mail("x1"), mail("x2"), mail("x3")], 10),
    );
    expect(again.map((n) => n.messageId)).toEqual(["x1", "x2", "x3"]);
    await withUser(db, f.maya, (tx) => finishSchoolMail(tx, run2, true));
    expect(await withUser(db, f.maya, (tx) => schoolMailSource(tx, run2, "m1"))).toBeNull();
    const run3 = uuidv7();
    expect(
      await withUser(db, f.maya, (tx) => noteSchoolMail(tx, run3, [mail("x1"), mail("x2")], 10)),
    ).toEqual([]);

    // A poison email gives up after three tries.
    let gaveUp = false;
    for (let n = 0; n < 4; n++) {
      const run = uuidv7();
      const got = await withUser(db, f.maya, (tx) => noteSchoolMail(tx, run, [mail("bad")], 1));
      if (got.length === 0) gaveUp = true;
      await withUser(db, f.maya, (tx) => finishSchoolMail(tx, run, false));
    }
    expect(gaveUp).toBe(true);
  });

  it("keys school mail on the connection: relabels when the address arrives, deletes by id", async () => {
    const f = await family();
    const conn = await gmailConnection(f.maya);
    const standIn = `Gmail account ${conn.slice(-4)}`;
    const address = "maya.late@example.com";
    const at = (account: string, id: string, connectionId: string | null = conn) => ({
      ...mail(id),
      account,
      connectionId,
    });

    // Read before the address was known, under the stand-in; an item is filed from it.
    const run1 = uuidv7();
    expect(
      await withUser(db, f.maya, (tx) => noteSchoolMail(tx, run1, [at(standIn, "late1")], 5)),
    ).toHaveLength(1);
    const source = await withUser(db, f.maya, (tx) => schoolMailSource(tx, run1, "m1"));
    await withUser(db, f.maya, (tx) =>
      fileSchoolItems(tx, {
        childMemberId: f.aarav,
        sourceKind: "mail",
        sourceId: source?.id ?? "",
        label: "Google Classroom email",
        link: null,
        items: [essay],
      }),
    );
    await withUser(db, f.maya, (tx) => finishSchoolMail(tx, run1, true));

    // The address arrives: the same email under it is not read again (the row is relabelled).
    expect(
      await withUser(db, f.maya, (tx) => noteSchoolMail(tx, uuidv7(), [at(address, "late1")], 5)),
    ).toEqual([]);
    // Someone else's connection, or one that is gone, is skipped.
    const arjunConn = await gmailConnection(f.arjun);
    expect(
      await withUser(db, f.maya, (tx) =>
        noteSchoolMail(
          tx,
          uuidv7(),
          [at(address, "late2", arjunConn), at(address, "late3", uuidv7())],
          5,
        ),
      ),
    ).toEqual([]);

    // An old mail row stays while an item still comes from it, so removal still finds the item.
    await seed(adminUrl, [
      [
        "update app.school_mail_seen set created_at = now() - interval '91 days' where id = $1",
        [source?.id],
      ],
    ]);
    await withSystem(db, (tx) => schoolRefreshed(tx, f.household));
    expect(await withUser(db, f.maya, (tx) => schoolMailItemCount(tx, address))).toBe(0);
    expect(await withUser(db, f.maya, (tx) => schoolMailItemCount(tx, address, [conn]))).toBe(1);
    expect(await withUser(db, f.maya, (tx) => forgetSchoolMail(tx, address, [conn]))).toBe(1);
    expect(await withUser(db, f.maya, (tx) => schoolItems(tx, f.aarav))).toEqual([]);
    // A run still holding that email files nothing once it is gone.
    expect(
      await withUser(db, f.maya, (tx) =>
        fileSchoolItems(tx, {
          childMemberId: f.aarav,
          sourceKind: "mail",
          sourceId: source?.id ?? "",
          label: "Google Classroom email",
          link: null,
          items: [essay],
        }),
      ),
    ).toBe(0);
    // Its mail rows went too: a reconnected mailbox reads it afresh.
    expect(
      await withUser(db, f.maya, (tx) => noteSchoolMail(tx, uuidv7(), [at(address, "late1")], 5)),
    ).toHaveLength(1);
  });
});

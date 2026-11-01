import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { ensureMyHousehold } from "./identity.js";
import {
  addFamilyTask,
  familyDuties,
  familyTasks,
  fileMailAlert,
  finishMailAlerts,
  forgetMailAlerts,
  type MailAlertCandidate,
  mailAlertItemCount,
  mailAlertsNotified,
  mailAlertsOn,
  mailAlertsOutbox,
  mailWatchChecked,
  mailWatchDue,
  noteMailAlerts,
  setFamilyDuty,
  setFamilyTaskDone,
  setMailAlerts,
} from "./mail-alerts.js";
import { adminQuery } from "./testing.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

/** Mail alerts and family tasks (ADR-0034): watching, reading once, routing, who sees what. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const admin = <T>(text: string, values: unknown[] = []) => adminQuery<T>(adminUrl, text, values);

async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const ravi = await seedUser(adminUrl, "Ravi");
  const aarav = await seedUser(adminUrl, "Aarav");
  await seed(adminUrl, [
    [
      `insert into app.household_members (id, household_id, user_id, role)
       values ($1, $2, $3, 'co_admin'), ($4, $2, $5, 'child')`,
      [uuidv7(), household, ravi, uuidv7(), aarav],
    ],
  ]);
  return { maya, ravi, aarav, household };
}

async function mailbox(user: string, sharing: "family_items" | "busy_free" = "family_items") {
  const id = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
       values ($1, $2, 'composio', $3, $4, 'gmail', $3, $5, '{}')`,
      [id, user, `ca_${uuidv7()}`, `${id.slice(-8)}@example.com`, sharing],
    ],
  ]);
  return { id, account: `${id.slice(-8)}@example.com` };
}

async function chat(user: string) {
  await seed(adminUrl, [
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
      [uuidv7(), `chat-${uuidv7()}`, user],
    ],
  ]);
}

const mail = (
  box: { id: string; account: string },
  shared: boolean,
  messageId = `msg-${uuidv7()}`,
): MailAlertCandidate => ({
  toolkit: "gmail",
  account: box.account,
  connectionId: box.id,
  messageId,
  shared,
  link: `https://mail.google.com/mail/#all/${messageId}`,
  receivedAt: new Date(),
});

const due = async (users: string[], every = 5) =>
  (await withSystem(db, (tx) => mailWatchDue(tx, 1000, every))).filter((d) =>
    users.includes(d.userId),
  );

/** Takes `mails` for a new run of `user`'s; returns the run's id and refs. */
async function take(user: string, mails: MailAlertCandidate[]) {
  const turn = uuidv7();
  const noted = await withUser(db, user, (tx) => noteMailAlerts(tx, turn, mails, 10, true));
  return { turn, refs: noted.map((n) => n.ref) };
}

describe("mail watch (ADR-0034)", () => {
  it("watches people with a mailbox from now, claims them, and waits the interval after a check", async () => {
    const f = await family();
    expect(await due([f.maya])).toEqual([]);
    await mailbox(f.maya);
    const [first] = await due([f.maya]);
    expect(first).toMatchObject({ userId: f.maya, householdId: f.household, boxAwake: false });
    expect(Math.abs(first!.startedAt.getTime() - Date.now())).toBeLessThan(60_000);
    // Claimed: not due again until the claim lapses or the check ends.
    expect(await due([f.maya])).toEqual([]);
    await withSystem(db, (tx) => mailWatchChecked(tx, f.maya));
    expect(await due([f.maya], 5)).toEqual([]);
    expect(await due([f.maya], 0)).toHaveLength(1);
  });

  it("stops while the person has turned alerts off, and starts from now when they turn them on", async () => {
    const f = await family();
    await mailbox(f.ravi);
    expect(await withUser(db, f.ravi, mailAlertsOn)).toBe(true);
    expect(await withUser(db, f.ravi, (tx) => setMailAlerts(tx, false))).toBe(true);
    expect(await withUser(db, f.ravi, mailAlertsOn)).toBe(false);
    expect(await due([f.ravi], 0)).toEqual([]);
    await admin(
      "update app.mail_watch set started_at = now() - interval '1 day' where user_id = $1",
      [f.ravi],
    );
    await withUser(db, f.ravi, (tx) => setMailAlerts(tx, true));
    const [back] = await due([f.ravi], 0);
    expect(Date.now() - back!.startedAt.getTime()).toBeLessThan(60_000);
  });

  it("says when the family's box is awake", async () => {
    const f = await family();
    await mailbox(f.maya);
    await seed(adminUrl, [
      [
        `insert into app.boxes (id, household_id, driver, status, secret_envelope)
         values ($1, $2, 'local', 'running', 'x')`,
        [uuidv7(), f.household],
      ],
    ]);
    expect((await due([f.maya]))[0]?.boxAwake).toBe(true);
  });
});

describe("reading mail once", () => {
  it("looks without writing, takes once with refs, and gives a failed run's mail back", async () => {
    const f = await family();
    const box = await mailbox(f.maya);
    const mails = [mail(box, true), mail(box, true)];
    const peek = await withUser(db, f.maya, (tx) => noteMailAlerts(tx, uuidv7(), mails, 10, false));
    expect(peek.map((p) => p.ref)).toEqual([null, null]);
    expect(await admin("select 1 from app.mail_alert_seen where user_id = $1", [f.maya])).toEqual(
      [],
    );
    const run = await take(f.maya, mails);
    expect(run.refs).toEqual(["m1", "m2"]);
    expect((await take(f.maya, mails)).refs).toEqual([]);
    await withUser(db, f.maya, (tx) => finishMailAlerts(tx, run.turn, false));
    expect((await take(f.maya, mails)).refs).toEqual(["m1", "m2"]);
  });

  it("skips mail from a connection that isn't the person's", async () => {
    const f = await family();
    const ravis = await mailbox(f.ravi);
    expect((await take(f.maya, [mail(ravis, true)])).refs).toEqual([]);
  });
});

describe("filing alerts and routing", () => {
  it("routes a shared mailbox's bill to whoever handles bills, and work mail to its owner only", async () => {
    const f = await family();
    const shared = await mailbox(f.maya, "family_items");
    const work = await mailbox(f.maya, "busy_free");
    expect(await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "bills", f.ravi))).toBe("ok");
    const run = await take(f.maya, [mail(shared, true), mail(shared, true), mail(work, false)]);
    const file = (ref: string, area: "bills" | "work" | "health") =>
      withUser(db, f.maya, (tx) =>
        fileMailAlert(tx, run.turn, ref, {
          area,
          title: `${area} thing`,
          due: "2026-11-14",
          amount: area === "bills" ? 182.4 : null,
          currency: area === "bills" ? "sgd" : null,
        }),
      );
    expect(await file("m1", "bills")).toMatchObject({
      outcome: "filed",
      assigneeId: f.ravi,
      private: false,
    });
    // A shared mailbox, an area nobody handles: the owner's, still on the family list.
    expect(await file("m2", "health")).toMatchObject({ assigneeId: f.maya, private: false });
    // A busy-or-free mailbox: the owner's own, private.
    expect(await file("m3", "bills")).toMatchObject({ assigneeId: f.maya, private: true });
    expect(await file("m1", "bills")).toEqual({ outcome: "exists" });
    expect(await file("m9", "bills")).toEqual({ outcome: "no_mail" });

    const ravisList = await withUser(db, f.ravi, (tx) => familyTasks(tx));
    expect(ravisList.map((t) => t.title).toSorted()).toEqual(["bills thing", "health thing"]);
    expect(ravisList.find((t) => t.title === "bills thing")).toMatchObject({
      amount: "182.40",
      currency: "SGD",
      dueOn: "2026-11-14",
      assigneeName: "Ravi",
      addedByName: "Maya",
      source: "mail",
    });
    expect(await withUser(db, f.maya, (tx) => familyTasks(tx))).toHaveLength(3);
    // A child sees none of it.
    expect(await withUser(db, f.aarav, (tx) => familyTasks(tx))).toEqual([]);
  });

  it("never files from mail another run is reading, and caps a person's alerts at 20 a day", async () => {
    const f = await family();
    const box = await mailbox(f.maya);
    const run = await take(f.maya, [mail(box, true)]);
    const slots = { area: "other" as const, title: "Something" };
    expect(await withUser(db, f.maya, (tx) => fileMailAlert(tx, uuidv7(), "m1", slots))).toEqual({
      outcome: "no_mail",
    });
    expect(await withUser(db, f.ravi, (tx) => fileMailAlert(tx, run.turn, "m1", slots))).toEqual({
      outcome: "no_mail",
    });
    await seed(
      adminUrl,
      Array.from({ length: 20 }, () => [
        `insert into app.family_tasks (id, household_id, user_id, title, source) values ($1, $2, $3, 't', 'mail')`,
        [uuidv7(), f.household, f.maya],
      ]),
    );
    expect(await withUser(db, f.maya, (tx) => fileMailAlert(tx, run.turn, "m1", slots))).toEqual({
      outcome: "limit",
    });
  });

  it("lets only parents say who handles what, and only adults", async () => {
    const f = await family();
    expect(await withUser(db, f.aarav, (tx) => setFamilyDuty(tx, "school", f.aarav))).toBe(
      "not_allowed",
    );
    expect(await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "school", f.aarav))).toBe(
      "not_adult",
    );
    expect(await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "work" as "bills", f.ravi))).toBe(
      "not_allowed",
    );
    await withUser(db, f.ravi, (tx) => setFamilyDuty(tx, "school", f.maya));
    expect(await withUser(db, f.aarav, familyDuties)).toEqual([
      { area: "school", userId: f.maya, name: "Maya" },
    ]);
    await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "school", null));
    expect(await withUser(db, f.maya, familyDuties)).toEqual([]);
  });
});

describe("messages for a run", () => {
  it("go to the assignee when they have a chat with Otie, else the owner, once", async () => {
    const f = await family();
    const box = await mailbox(f.maya);
    await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "bills", f.ravi));
    await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "school", f.maya));
    await chat(f.maya);
    await admin(
      "update app.household_members set quiet_start = '22:00', quiet_end = '07:00' where user_id = $1",
      [f.maya],
    );
    const run = await take(f.maya, [mail(box, true), mail(box, true)]);
    await withUser(db, f.maya, async (tx) => {
      await fileMailAlert(tx, run.turn, "m1", { area: "bills", title: "SP Group bill" });
      await fileMailAlert(tx, run.turn, "m2", { area: "school", title: "Sign the form" });
    });
    // Ravi has never messaged Otie: his goes to Maya.
    let out = await withSystem(db, (tx) => mailAlertsOutbox(tx, run.turn));
    expect(out.map((o) => [o.title, o.recipientId])).toEqual([
      ["SP Group bill", f.maya],
      ["Sign the form", f.maya],
    ]);
    expect(out[0]).toMatchObject({ ownerName: "Maya", quietStart: "22:00", quietEnd: "07:00" });
    await chat(f.ravi);
    out = await withSystem(db, (tx) => mailAlertsOutbox(tx, run.turn));
    expect(out[0]).toMatchObject({ recipientId: f.ravi, recipientName: "Ravi" });
    await withSystem(db, (tx) => mailAlertsNotified(tx, [out[0]!.taskId]));
    expect(
      (await withSystem(db, (tx) => mailAlertsOutbox(tx, run.turn))).map((o) => o.title),
    ).toEqual(["Sign the form"]);
  });
});

describe("tasks from chat", () => {
  it("are added, seen by the family's parents and the assignee, and ticked by any of them", async () => {
    const f = await family();
    const id = await withUser(db, f.ravi, (tx) =>
      addFamilyTask(tx, { title: "Renew passports", due: "2026-12-01", assigneeId: f.maya }),
    );
    expect(id).toBeTruthy();
    const mine = await withUser(db, f.maya, (tx) =>
      addFamilyTask(tx, { title: "Dentist", private: true }),
    );
    expect(
      await withUser(db, f.maya, (tx) => addFamilyTask(tx, { title: "x", assigneeId: uuidv7() })),
    ).toBeNull();
    expect((await withUser(db, f.ravi, (tx) => familyTasks(tx))).map((t) => t.title)).toEqual([
      "Renew passports",
    ]);
    expect(
      (await withUser(db, f.maya, (tx) => familyTasks(tx))).map((t) => t.title).toSorted(),
    ).toEqual(["Dentist", "Renew passports"]);
    expect(await withUser(db, f.ravi, (tx) => setFamilyTaskDone(tx, mine!, true))).toBe(false);
    expect(await withUser(db, f.maya, (tx) => setFamilyTaskDone(tx, id!, true))).toBe(true);
    expect((await withUser(db, f.ravi, (tx) => familyTasks(tx))).map((t) => t.title)).toEqual([]);
    expect(
      (await withUser(db, f.ravi, (tx) => familyTasks(tx, true))).map((t) => t.doneAt !== null),
    ).toEqual([true]);
  });
});

describe("removal and leaving", () => {
  it("removing a mailbox deletes the tasks filed from it", async () => {
    const f = await family();
    const box = await mailbox(f.maya);
    const run = await take(f.maya, [mail(box, true)]);
    await withUser(db, f.maya, (tx) =>
      fileMailAlert(tx, run.turn, "m1", { area: "home", title: "Parcel" }),
    );
    expect(await withUser(db, f.maya, (tx) => mailAlertItemCount(tx, box.account, [box.id]))).toBe(
      1,
    );
    expect(await withUser(db, f.maya, (tx) => forgetMailAlerts(tx, box.account, [box.id]))).toBe(1);
    expect(await withUser(db, f.maya, (tx) => familyTasks(tx))).toEqual([]);
  });

  it("leaving deletes their watch, their mail's tasks and private tasks, and unassigns them", async () => {
    const f = await family();
    const box = await mailbox(f.ravi);
    await withUser(db, f.maya, (tx) => setFamilyDuty(tx, "bills", f.ravi));
    const run = await take(f.ravi, [mail(box, true)]);
    await withUser(db, f.ravi, async (tx) => {
      await fileMailAlert(tx, run.turn, "m1", { area: "home", title: "From his mail" });
      await addFamilyTask(tx, { title: "His own", private: true });
    });
    await withUser(db, f.maya, (tx) =>
      addFamilyTask(tx, { title: "For Ravi", assigneeId: f.ravi }),
    );
    await due([f.ravi], 0);
    await admin("delete from app.household_members where user_id = $1", [f.ravi]);
    expect(
      await admin(
        `select (select count(*)::int from app.mail_watch where user_id = $1) as watch,
                (select count(*)::int from app.mail_alert_seen where user_id = $1) as seen,
                (select count(*)::int from app.family_duties where user_id = $1) as duties`,
        [f.ravi],
      ),
    ).toEqual([{ watch: 0, seen: 0, duties: 0 }]);
    expect(await withUser(db, f.maya, (tx) => familyTasks(tx))).toMatchObject([
      { title: "For Ravi", assigneeId: null },
    ]);
  });
});

describe("table access", () => {
  it("has no grants: members reach the tables only through the functions", async () => {
    const f = await family();
    for (const table of ["mail_watch", "mail_alert_seen", "family_duties", "family_tasks"])
      expect(
        await pgErrorOf(
          withUser(db, f.maya, (tx) => tx.execute(sql.raw(`select 1 from app.${table}`))),
        ),
      ).toMatch(/permission denied/);
  });
});

import { uuidv7 } from "@rift/core";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  claimEmailSend,
  dueSetupReminders,
  finishEmailSend,
  stopSetupReminders,
  suppressEmail,
} from "./email.js";
import { signInIdentity } from "./identity.js";
import { pgErrorOf, seed } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

/** A fictional person who signed up by email code and stopped setting up `idleHours` ago. */
async function stalled(idleHours: number, verified = true): Promise<{ id: string; email: string }> {
  const email = `maya.${uuidv7().slice(-12)}@example.com`;
  const r = await withSystem(db, (tx) =>
    signInIdentity(tx, {
      provider: verified ? "email" : "google",
      subject: verified ? email : `g-${uuidv7()}`,
      email,
      emailVerified: verified,
      newUserId: uuidv7(),
      identityId: uuidv7(),
      displayName: "Maya",
    }),
  );
  await setIdle(r!.userId, idleHours);
  return { id: r!.userId, email };
}

const setIdle = (userId: string, hours: number) =>
  seed(adminUrl, [
    [
      "update app.users set onboarding_activity_at = now() - make_interval(hours => $2) where id = $1",
      [userId, hours],
    ],
  ]);

const due = async (userId: string) =>
  (await withSystem(db, (tx) => dueSetupReminders(tx, 1000))).filter((d) => d.userId === userId);

async function send(userId: string, seq: 1 | 2): Promise<boolean> {
  const kind = `setup_reminder_${seq}`;
  return withUser(db, userId, async (tx) => {
    if (!(await claimEmailSend(tx, userId, kind))) return false;
    await finishEmailSend(tx, userId, kind, `em_${uuidv7()}`);
    return true;
  });
}

describe("setup reminders (24 h, then 72 h, then stop)", () => {
  it("are due after 24 hours of no setup activity, once", async () => {
    const maya = await stalled(25);
    expect(await due(maya.id)).toEqual([
      { userId: maya.id, email: maya.email, displayName: "Maya", seq: 1 },
    ]);
    expect(await send(maya.id, 1)).toBe(true);
    expect(await due(maya.id)).toEqual([]);
    expect(await send(maya.id, 1)).toBe(false); // never twice
  });

  it("send the second at 72 hours, then nothing more", async () => {
    const maya = await stalled(25);
    await send(maya.id, 1);
    await seed(adminUrl, [
      [
        "update app.email_sends set sent_at = now() - interval '49 hours' where user_id = $1",
        [maya.id],
      ],
    ]);
    expect(await due(maya.id)).toEqual([]); // only 25 h quiet
    await setIdle(maya.id, 73);
    expect((await due(maya.id)).map((d) => d.seq)).toEqual([2]);
    await send(maya.id, 2);
    await setIdle(maya.id, 500);
    expect(await due(maya.id)).toEqual([]);
  });

  it("retry a claimed reminder that was never sent", async () => {
    const maya = await stalled(30);
    await withUser(db, maya.id, (tx) => claimEmailSend(tx, maya.id, "setup_reminder_1"));
    expect((await due(maya.id)).map((d) => d.seq)).toEqual([1]);
  });

  it("skip recent activity, old accounts, finished accounts and unverified addresses", async () => {
    expect(await due((await stalled(2)).id)).toEqual([]);
    expect(await due((await stalled(24 * 31)).id)).toEqual([]);
    expect(await due((await stalled(30, false)).id)).toEqual([]);
    const done = await stalled(30);
    await seed(adminUrl, [
      ["update app.users set status = 'active', onboarding_step = null where id = $1", [done.id]],
    ]);
    expect(await due(done.id)).toEqual([]);
  });

  it("respect Stop reminders and bounced or complaining addresses", async () => {
    const off = await stalled(30);
    expect(await withSystem(db, (tx) => stopSetupReminders(tx, off.id))).toBe(true);
    expect(await due(off.id)).toEqual([]);
    expect(await withSystem(db, (tx) => stopSetupReminders(tx, uuidv7()))).toBe(false);

    const bounced = await stalled(30);
    await withSystem(db, (tx) => suppressEmail(tx, bounced.email.toUpperCase(), "bounce"));
    expect(await due(bounced.id)).toEqual([]);

    const complained = await stalled(30);
    await withSystem(db, (tx) => suppressEmail(tx, complained.email, "complaint"));
    await seed(adminUrl, [
      ["delete from app.email_suppressions where email = $1", [complained.email]],
    ]);
    expect(await due(complained.id)).toEqual([]); // a complaint also turned reminders off
  });

  it("keep suppressions unreadable to the app role, and sends per user", async () => {
    expect(
      await pgErrorOf(withSystem(db, (tx) => tx.execute("select * from app.email_suppressions"))),
    ).toMatch(/permission denied/);
    const a = await stalled(30);
    const b = await stalled(30);
    await send(a.id, 1);
    const seen = await withUser(db, b.id, (tx) => tx.execute("select * from app.email_sends"));
    expect(seen.rows).toEqual([]);
  });
});

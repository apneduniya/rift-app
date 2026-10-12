import { uuidv7 } from "@rift/core";
import { createDatabase, dueSetupReminders, signInIdentity, withSystem } from "@rift/db";
import { seed } from "@rift/db/testing";
import { DevOutbox, type EmailMessage, readUnsubscribeToken } from "@rift/email";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { configureSetupReminders, sendSetupReminder } from "./setup-reminders.js";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const KEY = "test-only-email-link-key-0123456789abcdef";
const outbox = new DevOutbox();

beforeAll(() => {
  configureSetupReminders({
    db,
    sender: outbox,
    publicUrl: "https://app.example.com",
    linkKey: KEY,
  });
});

async function stalledUser(hours: number): Promise<{ userId: string; email: string }> {
  const email = `maya.${uuidv7().slice(-12)}@example.com`;
  const r = await withSystem(db, (tx) =>
    signInIdentity(tx, {
      provider: "email",
      subject: email,
      email,
      emailVerified: true,
      newUserId: uuidv7(),
      identityId: uuidv7(),
      displayName: "Maya Tan",
    }),
  );
  await seed(inject("adminUrl"), [
    [
      "update app.users set onboarding_activity_at = now() - make_interval(hours => $2) where id = $1",
      [r!.userId, hours],
    ],
  ]);
  return { userId: r!.userId, email };
}

const sentTo = (email: string): EmailMessage[] => outbox.entries.filter((e) => e.to === email);

describe("setup reminder emails", () => {
  it("send the 24-hour reminder once, with a sign-in resume link and one-click unsubscribe", async () => {
    const maya = await stalledUser(25);
    const [due] = (await withSystem(db, (tx) => dueSetupReminders(tx, 1000))).filter(
      (d) => d.userId === maya.userId,
    );
    expect(due?.seq).toBe(1);
    expect(await sendSetupReminder(due!)).toBe("sent");
    expect(await sendSetupReminder(due!)).toBe("skipped");

    const [mail] = sentTo(maya.email);
    expect(sentTo(maya.email)).toHaveLength(1);
    expect(mail?.subject).toBe("Finish setting up Rift");
    expect(mail?.text).toContain("Hi Maya,");
    expect(mail?.text).toContain("https://app.example.com/signin");
    expect(mail?.idempotencyKey).toBe(`setup_reminder_1/${maya.userId}`);
    const unsub = mail?.headers?.["List-Unsubscribe"] ?? "";
    expect(mail?.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const token = new URL(unsub.slice(1, -1)).searchParams.get("t");
    expect(readUnsubscribeToken(token, KEY)).toBe(maya.userId);

    const after = await withSystem(db, (tx) => dueSetupReminders(tx, 1000));
    expect(after.some((d) => d.userId === maya.userId)).toBe(false);
  });
});

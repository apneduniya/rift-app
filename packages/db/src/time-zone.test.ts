import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { guessTimeZone } from "./gateway.js";
import { users } from "./schema/index.js";
import { seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

// +999 is an unassigned country code: never a real person (AGENTS.md).
async function linked(phone: string): Promise<string> {
  const id = await seedUser(adminUrl, "Maya");
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), id, phone],
    ],
  ]);
  return id;
}
const zoneOf = async (id: string) =>
  (await withUser(db, id, (tx) => tx.select().from(users).where(eq(users.id, id))))[0];

describe("time zone guesses never override a better source", () => {
  it("sets the zone from the number while it's still the default", async () => {
    const id = await linked("+99922220001");
    expect(await withSystem(db, (tx) => guessTimeZone(tx, "+99922220001", "Asia/Kolkata"))).toBe(
      true,
    );
    expect(await zoneOf(id)).toMatchObject({ timeZone: "Asia/Kolkata", timeZoneSource: "phone" });
  });

  it("leaves a zone the browser or the person set, and ignores unknown zones", async () => {
    const id = await linked("+99922220002");
    await withUser(db, id, (tx) =>
      tx
        .update(users)
        .set({ timeZone: "Europe/London", timeZoneSource: "browser" })
        .where(eq(users.id, id)),
    );
    expect(await withSystem(db, (tx) => guessTimeZone(tx, "+99922220002", "Asia/Kolkata"))).toBe(
      false,
    );
    expect(await withSystem(db, (tx) => guessTimeZone(tx, "+99922220002", "Mars/Olympus"))).toBe(
      false,
    );
    expect(await zoneOf(id)).toMatchObject({ timeZone: "Europe/London" });
  });
});

describe("note_app_connected", () => {
  it("adds one note to the owner's own private chat only", async () => {
    const { recordInbound } = await import("./gateway.js");
    const { noteAppConnected } = await import("./gateway.js");
    const { messages } = await import("./schema/index.js");
    const id = await linked("+99922220003");
    const other = await linked("+99922220004");
    const rec = await withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: "whatsapp",
        shard: 0,
        sender: "+99922220003",
        channelMessageId: "n1",
        text: "what's on my calendar?",
        media: [],
        forwarded: false,
        addressedToRift: true,
        sentAt: new Date(),
      }),
    );
    const conv = rec?.conversationId ?? "";
    const note = (user: string) =>
      withUser(db, user, (tx) => noteAppConnected(tx, conv, "Google Calendar", "ca_1"));
    expect(await note(other)).toBe(false);
    expect(await note(id)).toBe(true);
    expect(await note(id)).toBe(false);
    const rows = await withUser(db, id, (tx) =>
      tx.select().from(messages).where(eq(messages.conversationId, conv)),
    );
    expect(rows.map((r) => r.text)).toContain("[connected: Google Calendar]");
  });
});

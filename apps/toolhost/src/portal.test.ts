import type { AddressInfo } from "node:net";
import { signPortalAction, uuidv7 } from "@rift/core";
import {
  askWeekHandover,
  createDatabase,
  ensureMyHousehold,
  myWeekAsks,
  recordInbound,
  schema,
  storeWeekAccount,
  weekItems,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { type AppsClient, callTool, v1Tools } from "@rift/tools";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createToolhost } from "./server.js";

/** `/portal`: the Approvals page's Yes/No and Home's Undo, signed by the portal (ADR-0010 §4). */
const KEY = "test-only-portal-action-key-0123456789";
const { db, pool } = createDatabase(inject("appUrl"));
const sent: string[] = [];
const apps: AppsClient = {
  async accounts(_u, toolkits) {
    return toolkits.includes("gmail")
      ? [{ label: "priya@example.com", provider: "google", toolkit: "gmail", sharing: "busy_free" }]
      : [];
  },
  async execute(_u, action) {
    sent.push(action);
    return { ok: true, data: { id: `sent-${sent.length}` } };
  },
};
const tools = v1Tools();
const server = createToolhost({
  db,
  turnTokenKey: "test-only-turn-token-key-0123456789",
  tools,
  apps,
  portalActionKey: KEY,
});
const bare = createToolhost({ db, turnTokenKey: "test-only-turn-token-key-0123456789", tools });
let base = "";
let bareBase = "";
let priya = "";
let chat = "";

const PHONE = "+99933330077"; // +999: unassigned, never a real person (AGENTS.md)

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r));
  await new Promise<void>((r) => bare.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  bareBase = `http://127.0.0.1:${(bare.address() as AddressInfo).port}`;
  const adminUrl = inject("adminUrl");
  priya = await seedUser(adminUrl, "Priya");
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), priya, PHONE],
    ],
  ]);
  const rec = await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: PHONE,
      channelMessageId: "pt-1",
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
  chat = rec?.conversationId ?? "";
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => bare.close(r));
  await pool.end();
});

/** A mail card, made the way a chat turn makes one. */
async function mailCard(subject: string): Promise<string> {
  const r = await callTool(
    tools,
    "mail_send",
    { to: ["coach@club.example.com"], subject, body: "See you Saturday." },
    {
      db,
      claims: {
        userId: priya,
        turnId: uuidv7(),
        conversationId: chat,
        scope: { kind: "private" },
        tainted: false,
        run: { kind: "interactive" },
      },
      now: new Date(),
      timeZone: "Asia/Singapore",
      triggers: [],
      receipts: [],
      apps,
    },
  );
  return r.ok ? String((r.data as { approval_id: string }).approval_id) : "";
}

const post = (url: string, token?: string) =>
  fetch(`${url}/portal`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

describe("toolhost /portal", () => {
  it("is off without a key and refuses unsigned or forged requests", async () => {
    expect((await post(bareBase, "x")).status).toBe(404);
    expect((await post(base)).status).toBe(401);
    const forged = signPortalAction(
      priya,
      { op: "undo", executionId: uuidv7() },
      "another-key-that-is-long-enough-000",
      Date.now(),
    );
    expect((await post(base, forged)).status).toBe(401);
  });

  it("sends an approved mail once and settles the card as answered on the portal", async () => {
    const id = await mailCard("Saturday");
    const token = () =>
      signPortalAction(priya, { op: "approval", approvalId: id, answer: "yes" }, KEY, Date.now());
    const r = await post(base, token());
    expect(await r.json()).toEqual({ ok: true, message: "Done.", outcome: "done" });
    expect(await post(base, token()).then((x) => x.json())).toMatchObject({
      ok: false,
      outcome: "closed",
    });
    expect(sent).toEqual(["GMAIL_SEND_EMAIL"]);
    const [card] = await withUser(db, priya, (tx) =>
      tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id)),
    );
    expect(card).toMatchObject({ state: "executed", decidedVia: "portal" });
  });

  it("declines on No", async () => {
    const id = await mailCard("No thanks");
    const token = signPortalAction(
      priya,
      { op: "approval", approvalId: id, answer: "no" },
      KEY,
      Date.now(),
    );
    expect(await post(base, token).then((x) => x.json())).toMatchObject({
      ok: true,
      outcome: "declined",
    });
  });

  it("gives a Family Week item from the page: the click is the yes, recorded on the portal", async () => {
    const adminUrl = inject("adminUrl");
    const household = await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const ethan = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
        [ethan, household],
      ],
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
         values ($1, $2, 'composio', 'ca_pt_cal', 'priya.cal@example.com', 'googlecalendar', 'ca_pt_cal', 'family_items', '{}')`,
        [uuidv7(), priya],
      ],
    ]);
    const start = new Date(Date.now() + 2 * 864e5);
    await withUser(db, priya, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "priya.cal@example.com",
        from: new Date(Date.now() - 864e5),
        to: new Date(Date.now() + 8 * 864e5),
        ok: true,
        events: [
          {
            id: "pt-swim",
            title: "Swim class",
            location: null,
            startsAt: start,
            endsAt: new Date(start.getTime() + 3_600_000),
            allDay: false,
          },
        ],
      }),
    );
    const [item] = await withUser(db, priya, (tx) =>
      weekItems(tx, new Date(Date.now() - 864e5), new Date(Date.now() + 8 * 864e5)),
    );
    const token = signPortalAction(
      priya,
      { op: "week_handover", itemId: item?.id ?? "", toMemberId: ethan },
      KEY,
      Date.now(),
    );
    expect(await post(base, token).then((x) => x.json())).toEqual({ ok: true, message: "Done." });
    const [after] = await withUser(db, priya, (tx) =>
      weekItems(tx, new Date(Date.now() - 864e5), new Date(Date.now() + 8 * 864e5)),
    );
    expect(after?.ownerMemberId).toBe(ethan);
    const [card] = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.approvalRequests)
        .where(eq(schema.approvalRequests.tool, "family_week_ask_handover")),
    );
    expect(card).toMatchObject({ state: "executed", decidedVia: "portal" });
    // Someone not in the family, or a busy block: refused in plain words.
    const stranger = signPortalAction(
      priya,
      { op: "week_handover", itemId: uuidv7(), toMemberId: ethan },
      KEY,
      Date.now(),
    );
    expect(await post(base, stranger).then((x) => x.json())).toEqual({
      ok: false,
      message: "No such item on Family Week.",
    });
  });

  it("answers a Family Week ask from Home: Give it, recorded on the portal, once", async () => {
    const adminUrl = inject("adminUrl");
    const household = await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const arjun = await seedUser(adminUrl, "Arjun Rao");
    const arjunMember = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'co_admin', 'sky')",
        [arjunMember, household, arjun],
      ],
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
         values ($1, $2, 'composio', 'ca_pt_cal2', 'priya.cal2@example.com', 'googlecalendar', 'ca_pt_cal2', 'family_items', '{}')`,
        [uuidv7(), priya],
      ],
    ]);
    const start = new Date(Date.now() + 3 * 864e5);
    const window = [new Date(Date.now() - 864e5), new Date(Date.now() + 8 * 864e5)] as const;
    await withUser(db, priya, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "priya.cal2@example.com",
        from: window[0],
        to: window[1],
        ok: true,
        events: [
          {
            id: "pt-piano",
            title: "Piano pickup",
            location: null,
            startsAt: start,
            endsAt: new Date(start.getTime() + 3_600_000),
            allDay: false,
          },
        ],
      }),
    );
    const piano = (await withUser(db, priya, (tx) => weekItems(tx, ...window))).find(
      (i) => i.title === "Piano pickup",
    );
    const handoverId = uuidv7();
    // Arjun asks to take it ("I'll take it"): Priya's yes is the one it waits for.
    expect(
      await withUser(db, arjun, (tx) =>
        askWeekHandover(tx, {
          id: handoverId,
          itemId: piano?.id ?? "",
          toMemberId: arjunMember,
          outboxId: uuidv7(),
          payload: { text: "Arjun would like to take it" },
        }),
      ),
    ).toBe("asked");
    const answer = (user: string) =>
      post(
        base,
        signPortalAction(
          user,
          { op: "week_handover_answer", handoverId, answer: "yes" },
          KEY,
          Date.now(),
        ),
      ).then((x) => x.json());
    // Only the person it waits for can answer it.
    expect(await answer(arjun)).toEqual({ ok: false, message: "That ask isn't open any more." });
    expect(await answer(priya)).toEqual({
      ok: true,
      message:
        "Done. “Piano pickup” is Arjun's now, in Arjun's colour on Family Week. I told Arjun.",
    });
    expect(await answer(priya)).toEqual({ ok: false, message: "That ask isn't open any more." });
    const after = (await withUser(db, priya, (tx) => weekItems(tx, ...window))).find(
      (i) => i.id === piano?.id,
    );
    expect(after?.ownerMemberId).toBe(arjunMember);
    // Her yes covers taking it off her calendar: recorded as answered on the portal.
    const [card] = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.approvalRequests)
        .where(eq(schema.approvalRequests.tool, "family_week_answer_handover")),
    );
    expect(card).toMatchObject({ state: "executed", decidedVia: "portal" });
  });

  it("makes a family item private for its calendar's owner only, and cancels open asks", async () => {
    const adminUrl = inject("adminUrl");
    const household = await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const dev = await seedUser(adminUrl, "Dev Rao"); // Priya's son, with his own chat
    const devMember = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'child', 'rose')",
        [devMember, household, dev],
      ],
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
         values ($1, $2, 'composio', 'ca_pt_cal3', 'priya.cal3@example.com', 'googlecalendar', 'ca_pt_cal3', 'busy_free', '{}')`,
        [uuidv7(), priya],
      ],
    ]);
    const start = new Date(Date.now() + 4 * 864e5);
    const window = [new Date(Date.now() - 864e5), new Date(Date.now() + 8 * 864e5)] as const;
    await withUser(db, priya, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "priya.cal3@example.com",
        from: window[0],
        to: window[1],
        ok: true,
        events: [
          {
            id: "pt-ballet",
            title: "Ballet pickup",
            location: null,
            startsAt: start,
            endsAt: new Date(start.getTime() + 3_600_000),
            allDay: false,
          },
        ],
      }),
    );
    const ballet = (await withUser(db, priya, (tx) => weekItems(tx, ...window))).find(
      (i) => i.title === "Ballet pickup",
    );
    // Handed over onto this busy/free calendar earlier, by Dev: a family item (ADR-0022
    // amendment). Dev has messaged Otie (his number is verified), so he can be told.
    const devChat = uuidv7();
    const devNumber = `+9992${Math.floor(Math.random() * 1e8)}`;
    await seed(adminUrl, [
      [
        "update app.week_items set family_item = true, previous_owner_member_id = $2, owner_changed_at = now() where id = $1",
        [ballet?.id, devMember],
      ],
      [
        "insert into app.conversations (id, channel, external_chat_id, user_id, last_message_at) values ($1, 'whatsapp', $2, $3, now())",
        [devChat, devNumber, dev],
      ],
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), dev, devNumber],
      ],
    ]);
    const handoverId = uuidv7();
    expect(
      await withUser(db, dev, (tx) =>
        askWeekHandover(tx, {
          id: handoverId,
          itemId: ballet?.id ?? "",
          toMemberId: devMember,
          outboxId: uuidv7(),
          payload: { text: "Dev would like to take it" },
        }),
      ),
    ).toBe("asked");
    expect((await withUser(db, priya, (tx) => myWeekAsks(tx))).map((a) => a.id)).toContain(
      handoverId,
    );
    const makePrivate = (user: string) =>
      post(
        base,
        signPortalAction(
          user,
          { op: "week_make_private", itemId: ballet?.id ?? "" },
          KEY,
          Date.now(),
        ),
      ).then((x) => x.json());
    // Not his calendar: refused, and nothing changes.
    expect(await makePrivate(dev)).toEqual({
      ok: false,
      message: "Only the person whose calendar it's on can make it private.",
    });
    expect(await makePrivate(priya)).toEqual({
      ok: true,
      message:
        "Done. Your family sees it the way that calendar is shared again. Open asks for it were cancelled. Otie told the person who had it before.",
    });
    expect(await makePrivate(priya)).toEqual({ ok: true, message: "It's already private." });
    // One line in Dev's own chat, once (Adarsh, 2026-10-22).
    const told = await withUser(db, dev, (tx) =>
      tx
        .select({ payload: schema.outboxMessages.payload })
        .from(schema.outboxMessages)
        .where(eq(schema.outboxMessages.conversationId, devChat)),
    );
    expect(told).toHaveLength(1);
    expect((told[0]?.payload as { text: string } | undefined)?.text).toMatch(
      /^Priya made “Ballet pickup” \(.+\) private\. It's no longer a family item/,
    );
    const after = (await withUser(db, priya, (tx) => weekItems(tx, ...window))).find(
      (i) => i.id === ballet?.id,
    );
    expect(after).toMatchObject({ familyItem: false, shared: false });
    // Dev sees it as busy again, and his ask is gone.
    const seen = (await withUser(db, dev, (tx) => weekItems(tx, ...window))).find(
      (i) => i.id === ballet?.id,
    );
    expect(seen).toMatchObject({ busy: true, title: null });
    // The ask waited for Priya's yes; it is no longer open.
    const open = await withUser(db, priya, (tx) => myWeekAsks(tx));
    expect(open.map((a) => a.id)).not.toContain(handoverId);
    // An item that isn't anyone's here: refused in the same words.
    const stranger = signPortalAction(
      priya,
      { op: "week_make_private", itemId: uuidv7() },
      KEY,
      Date.now(),
    );
    expect(await post(base, stranger).then((x) => x.json())).toMatchObject({ ok: false });
  });

  it("answers an undo of something that can't be undone in plain words", async () => {
    const token = signPortalAction(priya, { op: "undo", executionId: uuidv7() }, KEY, Date.now());
    expect(await post(base, token).then((x) => x.json())).toEqual({
      ok: false,
      message: "There's nothing to undo here.",
    });
  });
});

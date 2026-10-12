import { describe, expect, it } from "vitest";
import { fromGroupCreate, fromParticipantsUpdate, type MembershipContext } from "./membership.js";

// libphonenumber example numbers (valid, fictional); +999 doesn't pass normalisation.
const RIFT = "6591234567@s.whatsapp.net";
const MAYA = "6581234567@s.whatsapp.net";
const LEO = "6581234568@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";
const AT = new Date("2026-10-12T09:00:00Z");

function ctx(over: Partial<MembershipContext> = {}): MembershipContext {
  return {
    shard: 0,
    self: { pn: `6591234567:4@s.whatsapp.net`, lid: "900000000000001@lid" },
    resolveLid: (lid) => Promise.resolve(lid === "333@lid" ? "+6581234568" : null),
    groupMetadata: (id) =>
      Promise.resolve({
        id,
        owner: undefined,
        subject: "Tan family",
        participants: [{ id: MAYA }, { id: "333@lid" }, { id: "900000000000001@lid" }],
      }),
    now: () => AT,
    ...over,
  };
}

describe("WhatsApp group membership → MembershipEvent", () => {
  it("a group created with Rift in it", async () => {
    const e = await fromGroupCreate(
      {
        id: GROUP,
        owner: "111@lid",
        ownerPn: MAYA,
        subject: "Tan family",
        participants: [{ id: MAYA }, { id: "333@lid" }, { id: RIFT }],
      },
      ctx(),
    );
    expect(e).toEqual({
      channel: "whatsapp",
      shard: 0,
      groupId: GROUP,
      groupName: "Tan family",
      action: "created",
      actor: "+6581234567",
      participants: ["+6581234567", "+6581234568", "+6591234567"],
      members: ["+6581234567", "+6581234568", "+6591234567"],
      at: AT,
    });
  });

  it("Rift added by LID maps to its own number, members from the group", async () => {
    const e = await fromParticipantsUpdate(
      {
        id: GROUP,
        author: "111@lid",
        authorPn: MAYA,
        participants: [{ id: "900000000000001@lid" }],
        action: "add",
      },
      ctx(),
    );
    expect(e).toMatchObject({
      action: "added",
      actor: "+6581234567",
      participants: ["+6591234567"],
      members: ["+6581234567", "+6581234568", "+6591234567"],
      groupName: "Tan family",
    });
  });

  it("someone leaving vs being removed", async () => {
    const left = await fromParticipantsUpdate(
      { id: GROUP, author: LEO, participants: [{ id: LEO }], action: "remove" },
      ctx(),
    );
    expect(left?.action).toBe("left");
    const removed = await fromParticipantsUpdate(
      { id: GROUP, author: MAYA, participants: [{ id: LEO }], action: "remove" },
      ctx(),
    );
    expect(removed?.action).toBe("removed");
  });

  it("Rift removed: no member lookup (it would fail), members empty", async () => {
    let looked = false;
    const e = await fromParticipantsUpdate(
      { id: GROUP, author: MAYA, participants: [{ id: RIFT }], action: "remove" },
      ctx({
        groupMetadata: () => {
          looked = true;
          return Promise.reject(new Error("not a participant"));
        },
      }),
    );
    expect(looked).toBe(false);
    expect(e).toMatchObject({ action: "removed", participants: ["+6591234567"], members: [] });
  });

  it("falls back to the event's people when the member list can't be fetched", async () => {
    const e = await fromParticipantsUpdate(
      { id: GROUP, author: MAYA, participants: [{ id: LEO }], action: "add" },
      ctx({ groupMetadata: () => Promise.reject(new Error("timeout")) }),
    );
    expect(e?.members).toEqual(["+6581234567", "+6581234568"]);
  });

  it("ignores promotions and unmappable people", async () => {
    expect(
      await fromParticipantsUpdate(
        { id: GROUP, author: MAYA, participants: [{ id: LEO }], action: "promote" },
        ctx(),
      ),
    ).toBeNull();
    expect(
      await fromParticipantsUpdate(
        { id: GROUP, author: "999@lid", participants: [{ id: LEO }], action: "add" },
        ctx(),
      ),
    ).toBeNull();
  });
});

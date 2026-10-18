import { describe, expect, it } from "vitest";
import { fromWireText, parseMentions, toWireText } from "../src/shared/mentions.js";
import type { Person } from "../src/shared/model.js";
import { EMPTY, seed } from "../src/server/seed.js";
import { SimError, SimState, type StateEvent } from "../src/server/state.js";

function world() {
  const state = new SimState(structuredClone(EMPTY), "+99900000000");
  seed(state);
  const by = (name: string) => {
    const p = state.listPeople().find((x) => x.name === name);
    if (!p) throw new Error(name);
    return p;
  };
  const family = state.listChats().find((c) => c.name === "Family")!;
  const events: StateEvent[] = [];
  state.on((e) => events.push(e));
  return {
    state,
    priya: by("Priya"),
    arjun: by("Arjun"),
    ravi: by("Ravi (driver)"),
    family,
    events,
  };
}

describe("seed", () => {
  it("creates three fictional +999 people, Otie, and the Family group", () => {
    const { state, priya, arjun, family } = world();
    expect(state.listPeople().map((p) => p.phone)).toEqual([
      "+99900000000",
      "+99910000001",
      "+99910000002",
      "+99910000003",
    ]);
    expect(state.rift()).toMatchObject({ isRift: true, name: "Otie" });
    expect(family.members).toEqual([priya.id, arjun.id, state.riftId]);
    expect(family.admins).toEqual([priya.id]);
    expect(family.joined[state.riftId]?.addedBy).toBe(priya.id);
  });

  it("refuses numbers outside +999", () => {
    const { state } = world();
    expect(() => state.createPerson("Real", { phone: "+6581234567" })).toThrow(SimError);
    expect(state.createPerson("Meera").phone).toBe("+99910000004");
  });
});

describe("groups", () => {
  it("writes WhatsApp-style system messages for create, add, remove and leave", () => {
    const { state, priya, arjun, ravi, family } = world();
    state.addMembers(family.id, priya.id, [ravi.id]);
    state.removeMember(family.id, priya.id, ravi.id);
    state.leaveGroup(family.id, arjun.id);
    const sys = state.listMessages(family.id).map((m) => m.system);
    expect(sys.map((s) => s?.action)).toEqual(["created", "added", "added", "removed", "left"]);
    expect(sys[1]?.targetIds).toEqual([arjun.id, state.riftId]);
    expect(state.chat(family.id)?.former).toEqual([ravi.id, arjun.id]);
  });

  it("only admins add or remove; removed members can't send", () => {
    const { state, priya, arjun, ravi, family } = world();
    expect(() => state.addMembers(family.id, arjun.id, [ravi.id])).toThrow(/admins/);
    state.removeMember(family.id, priya.id, arjun.id);
    expect(() => state.sendMessage({ chatId: family.id, senderId: arjun.id, text: "hi" })).toThrow(
      /no longer a member/,
    );
  });

  it("emits membership events with the members before the change", () => {
    const { state, priya, family, events } = world();
    state.removeMember(family.id, priya.id, state.riftId);
    const e = events.find((x) => x.type === "membership");
    expect(e?.type === "membership" && e.before.includes(state.riftId)).toBe(true);
    expect(e?.type === "membership" && e.chat.members.includes(state.riftId)).toBe(false);
  });

  it("promotes a member when the last admin leaves", () => {
    const { state, priya, arjun, family } = world();
    state.leaveGroup(family.id, priya.id);
    expect(state.chat(family.id)?.admins).toEqual([arjun.id]);
  });
});

describe("messages", () => {
  it("parses @mentions into person ids and drops self-mentions", () => {
    const { state, priya, family } = world();
    const m = state.sendMessage({ chatId: family.id, senderId: priya.id, text: "@Otie @Priya hi" });
    expect(m.mentions).toEqual([state.riftId]);
  });

  it("tracks ticks per recipient: sent, delivered on connect, read on open", () => {
    const { state, priya, arjun, family } = world();
    state.setConnected(arjun.id, 1);
    const m = state.sendMessage({ chatId: family.id, senderId: priya.id, text: "dinner?" });
    expect(m.status).toEqual({ [arjun.id]: "delivered", [state.riftId]: "sent" });
    state.setConnected(state.riftId, 1);
    expect(m.status[state.riftId]).toBe("delivered");
    state.markRead(family.id, arjun.id);
    expect(m.status[arjun.id]).toBe("read");
  });

  it("flags Otie writing first in a 1:1 as a reply-first violation", () => {
    const { state, ravi, priya } = world();
    const cold = state.directChat(state.riftId, ravi.id);
    expect(
      state.sendMessage({ chatId: cold.id, senderId: state.riftId, text: "hi" }).riftFirstContact,
    ).toBe(true);
    const warm = state.directChat(priya.id, state.riftId);
    state.sendMessage({ chatId: warm.id, senderId: priya.id, text: "hi" });
    expect(
      state.sendMessage({ chatId: warm.id, senderId: state.riftId, text: "hello" })
        .riftFirstContact,
    ).toBeUndefined();
  });

  it("quotes, forwards and deletes", () => {
    const { state, priya, arjun, family } = world();
    const a = state.sendMessage({ chatId: family.id, senderId: priya.id, text: "pick up at 4" });
    const b = state.sendMessage({
      chatId: family.id,
      senderId: arjun.id,
      text: "ok",
      quotedId: a.id,
    });
    expect(b.quotedId).toBe(a.id);
    const dm = state.directChat(arjun.id, priya.id);
    const [fwd] = state.forward(a.id, arjun.id, [dm.id]);
    expect(fwd?.forwarded).toBe(true);
    expect(() => state.deleteMessage(a.id, arjun.id)).toThrow(SimError);
    expect(state.deleteMessage(a.id, priya.id).text).toBe("");
  });

  it("reuses the existing direct chat and round-trips through JSON", () => {
    const { state, priya, arjun } = world();
    expect(state.directChat(priya.id, arjun.id).id).toBe(state.directChat(arjun.id, priya.id).id);
    const copy = new SimState(JSON.parse(JSON.stringify(state.toJSON())), "+99900000000");
    expect(copy.riftId).toBe(state.riftId);
    expect(copy.listChats()).toHaveLength(state.listChats().length);
  });

  it("renames a bot saved before the rebrand to Otie, so @Otie mentions resolve", () => {
    const { state } = world();
    const saved = JSON.parse(JSON.stringify(state.toJSON())) as ReturnType<typeof state.toJSON>;
    for (const p of saved.people) if (p.isRift) p.name = "Rift";
    const copy = new SimState(saved, "+99900000000");
    expect(copy.rift().name).toBe("Otie");
    expect(parseMentions("@Otie hi", copy.listPeople())).toEqual([copy.riftId]);
  });
});

describe("presence", () => {
  it("never shows Otie online unless the bot says so", () => {
    const { state, priya } = world();
    state.setConnected(state.riftId, 1);
    expect(state.presenceOf(state.riftId).online).toBe(false);
    state.setPresence(state.riftId, true);
    expect(state.presenceOf(state.riftId).online).toBe(true);
    state.setConnected(state.riftId, -1);
    expect(state.presenceOf(state.riftId)).toMatchObject({ online: false });
    state.setConnected(priya.id, 1);
    expect(state.presenceOf(priya.id).online).toBe(true);
  });
});

describe("mention text", () => {
  const people: Person[] = [
    { id: "a", name: "Ravi", phone: "+99910000005", color: "", createdAt: 0 },
    { id: "b", name: "Ravi (driver)", phone: "+99910000003", color: "", createdAt: 0 },
    { id: "r", name: "Otie", phone: "+99900000000", color: "", createdAt: 0 },
  ];

  it("prefers the longest name and reads numbers", () => {
    expect(parseMentions("@Ravi (driver) can you", people)).toEqual(["b"]);
    expect(parseMentions("ping @99900000000 and @ravi", people).toSorted()).toEqual(["a", "r"]);
    expect(parseMentions("mail me at x@Otie.com", people)).toEqual([]);
  });

  it("converts between display and wire form", () => {
    const wire = toWireText("@Otie what's on, @Ravi (driver)?", [people[2]!, people[1]!]);
    expect(wire).toBe("@99900000000 what's on, @99910000003?");
    expect(fromWireText(wire, [people[2]!, people[1]!])).toBe("@Otie what's on, @Ravi (driver)?");
  });
});

describe("reactions and edits", () => {
  it("keeps one reaction per person, replaces it, and removes it with an empty emoji", () => {
    const { state, priya, arjun, family, events } = world();
    const m = state.sendMessage({ chatId: family.id, senderId: priya.id, text: "pizza?" });
    state.react(m.id, arjun.id, "👍");
    state.react(m.id, arjun.id, "❤️");
    state.react(m.id, priya.id, "😂");
    expect(state.message(m.id)?.reactions).toEqual({ [arjun.id]: "❤️", [priya.id]: "😂" });
    state.react(m.id, arjun.id, "");
    state.react(m.id, priya.id, "");
    expect(state.message(m.id)?.reactions).toBeUndefined();
    const ids = events.flatMap((e) => (e.type === "reaction" ? [e.id] : []));
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    expect(() => state.react(m.id, arjun.id, "nice")).toThrow(SimError);
  });

  it("lets only the sender edit, re-reads mentions and marks it edited", () => {
    const { state, priya, arjun, family, events } = world();
    const m = state.sendMessage({ chatId: family.id, senderId: priya.id, text: "dinner at 7" });
    expect(() => state.editMessage(m.id, arjun.id, "mine now")).toThrow(SimError);
    state.editMessage(m.id, priya.id, "@Arjun dinner at 8");
    expect(state.message(m.id)).toMatchObject({
      text: "@Arjun dinner at 8",
      mentions: [arjun.id],
      editedAt: expect.any(Number),
    });
    expect(events.filter((e) => e.type === "edited")).toHaveLength(1);
  });

  it("announces a delete once and drops its reactions", () => {
    const { state, priya, arjun, family, events } = world();
    const m = state.sendMessage({ chatId: family.id, senderId: priya.id, text: "oops" });
    state.react(m.id, arjun.id, "😮");
    state.deleteMessage(m.id, priya.id);
    state.deleteMessage(m.id, priya.id);
    expect(state.message(m.id)?.reactions).toBeUndefined();
    expect(events.filter((e) => e.type === "deleted")).toHaveLength(1);
    expect(() => state.react(m.id, arjun.id, "👍")).toThrow(SimError);
  });
});

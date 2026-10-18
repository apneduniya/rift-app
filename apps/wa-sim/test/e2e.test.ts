import { DemoBot, OutboundPacer, SimulatorAdapter } from "@rift/channels";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Message } from "../src/shared/model.js";
import type { UiEvent } from "../src/shared/ui-protocol.js";
import type { SimServer } from "../src/server/server.js";
import { type JsonClient, personId, personTab, say, startSim, TOKEN } from "./helpers.js";

let sim: SimServer;
let adapter: SimulatorAdapter;
let priya: JsonClient;
const lines: string[] = [];
/** Otie messages already returned; later frames for them are status updates. */
const seen = new Set<string>();

beforeEach(async () => {
  sim = await startSim();
  const bot = new DemoBot({ shard: 0, probeTo: "+99910000003", log: (l) => lines.push(l) });
  adapter = new SimulatorAdapter({
    url: `ws://localhost:${sim.port}/bot`,
    token: TOKEN,
    shard: 0,
    canMessage: bot.canMessage,
    pacer: new OutboundPacer({ perMinute: 600, burst: 10, jitterMs: [0, 0] }),
  });
  await adapter.start(bot.handlerFor(adapter));
  await adapter.ready();
  priya = await personTab(sim, personId(sim, "Priya"));
});

afterEach(async () => {
  priya.close();
  await adapter.stop();
  await sim.close();
  lines.length = 0;
});

/** Next new message from Otie that Priya's tab sees. */
async function fromRift(chatId: string): Promise<Message> {
  type MessageEvent = Extract<UiEvent, { type: "message" }>;
  const f = await priya.next(
    (e): e is MessageEvent =>
      e.type === "message" &&
      (e as MessageEvent).message.senderId === sim.state.riftId &&
      (e as MessageEvent).message.chatId === chatId &&
      !seen.has((e as MessageEvent).message.id),
  );
  seen.add(f.message.id);
  return f.message;
}

describe("fake person ↔ demo bot over the simulator", () => {
  it("menu → numbered list → '1 3' → Saved", async () => {
    const dm = sim.state.directChat(personId(sim, "Priya"), sim.state.riftId);
    say(priya, { type: "send", chatId: dm.id, text: "menu" });
    const list = await fromRift(dm.id);
    expect(list.text).toContain("1. Ava swim Fri 4pm\n2. Leo chess Tue 5pm\n3. Bin day Thu");
    expect(list.text).toContain("Reply with the numbers you want");
    expect(list.riftFirstContact).toBeUndefined();

    say(priya, { type: "send", chatId: dm.id, text: "1 3" });
    expect((await fromRift(dm.id)).text).toBe("Saved: Ava swim Fri 4pm; Bin day Thu.");
  });

  it("probe: reply-first blocks messaging Ravi, who exists but never wrote", async () => {
    const dm = sim.state.directChat(personId(sim, "Priya"), sim.state.riftId);
    say(priya, { type: "send", chatId: dm.id, text: "probe" });
    expect((await fromRift(dm.id)).text).toMatch(/^Reply-first works/);
    const ravi = personId(sim, "Ravi (driver)");
    const toRavi = sim.state
      .listChats()
      .filter((c) => c.members.includes(ravi) && c.kind === "direct");
    expect(toRavi).toEqual([]);
  });

  it("in a group, replies only when Otie is mentioned", async () => {
    const family = sim.state.listChats().find((c) => c.name === "Family")!;
    say(priya, { type: "send", chatId: family.id, text: "menu" });
    say(priya, { type: "send", chatId: family.id, text: "@Otie menu" });
    const reply = await fromRift(family.id);
    expect(reply.text).toContain("Keep which?");
    expect(lines.some((l) => l.includes("not addressed to Otie"))).toBe(true);
  });

  it("downloads media and acknowledges the size", async () => {
    const dm = sim.state.directChat(personId(sim, "Priya"), sim.state.riftId);
    const res = await fetch(`${sim.url}/api/media?name=list.pdf`, {
      method: "POST",
      headers: { "content-type": "application/pdf" },
      body: new Uint8Array(10),
    });
    const { media } = (await res.json()) as { media: { id: string } };
    say(priya, { type: "send", chatId: dm.id, text: "school list", mediaIds: [media.id] });
    expect((await fromRift(dm.id)).text).toBe('Got it: document 10 bytes — caption "school list".');
  });
});

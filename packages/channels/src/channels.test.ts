import { describe, expect, it } from "vitest";
import { OutboundGate } from "./outbound.js";
import { e164ToJid, jidToE164, timeZoneForNumber, toE164 } from "./phone.js";
import { OutboundPacer, withinProactiveCap } from "./rate-limit.js";
import { parseChoiceReply, renderWhatsApp, whatsAppFormatting } from "./render.js";
import { mayMessage, mayPostInGroup } from "./reply-first.js";

const choices = [
  { id: "a", label: "Ava swim Fri 4pm" },
  { id: "b", label: "Leo chess Tue 5pm" },
  { id: "c", label: "Bin day Thu" },
];

describe("renderWhatsApp (ADR-0002 §6)", () => {
  it("passes plain text through", () => {
    expect(renderWhatsApp({ text: "Done." })).toBe("Done.");
  });

  it("numbers choices and explains how to answer", () => {
    const out = renderWhatsApp({ text: "Keep which?", choices, multiSelect: true });
    expect(out).toContain("1. Ava swim Fri 4pm\n2. Leo chess Tue 5pm\n3. Bin day Thu");
    expect(out).toContain("'all' or 'none'");
  });

  it("doesn't repeat options the text already lists as 1 to n", () => {
    const text =
      "Shall I do one of these?\n1. Send you a link to connect your calendar\n2. Remind you about the slip\n3. Both";
    const two = [
      { id: "cal", label: "Connect calendar" },
      { id: "rem", label: "Remind me" },
      { id: "both", label: "Both" },
    ];
    expect(renderWhatsApp({ text, choices: two })).toBe(`${text}\n\nReply with a number.`);
    // A list of another length, or one that isn't at the end, still gets the choices.
    expect(renderWhatsApp({ text: "Options:\n1. A\n2. B", choices: two })).toContain(
      "1. Connect calendar",
    );
    expect(renderWhatsApp({ text: "1. A\n2. B\n3. C\nWhich one?", choices: two })).toContain(
      "1. Connect calendar",
    );
  });
});

it("puts the footer after the choices", () => {
  const out = renderWhatsApp({ text: "Got it.", choices, footer: "Saved: Ava swim Fri 4pm." });
  expect(out.endsWith("Reply with a number.\n\nSaved: Ava swim Fri 4pm.")).toBe(true);
  expect(renderWhatsApp({ text: "Got it.", footer: "Saved: x." })).toBe("Got it.\n\nSaved: x.");
});

describe("parseChoiceReply", () => {
  it("reads single answers", () => {
    expect(parseChoiceReply("2", choices)).toEqual(["b"]);
    expect(parseChoiceReply(" 1. ", choices)).toEqual(["a"]);
  });

  it("reads several answers only when allowed", () => {
    expect(parseChoiceReply("1 3", choices, true)).toEqual(["a", "c"]);
    expect(parseChoiceReply("1, 3", choices, true)).toEqual(["a", "c"]);
    expect(parseChoiceReply("1 and 3", choices, true)).toEqual(["a", "c"]);
    expect(parseChoiceReply("1 3", choices)).toBeNull();
  });

  it("understands all and none for multi-select", () => {
    expect(parseChoiceReply("All", choices, true)).toEqual(["a", "b", "c"]);
    expect(parseChoiceReply("none", choices, true)).toEqual([]);
  });

  it("returns null for anything that isn't an answer", () => {
    expect(parseChoiceReply("yes please", choices)).toBeNull();
    expect(parseChoiceReply("4", choices)).toBeNull();
    expect(parseChoiceReply("0", choices)).toBeNull();
  });
});

describe("reply-first (ADR-0002 §3)", () => {
  it("never messages an identity that hasn't messaged Rift", () => {
    expect(mayMessage({ hasMessagedRift: false, optedOut: false })).toEqual({
      allowed: false,
      reason: "never_messaged",
    });
  });

  it("respects STOP even for known users", () => {
    expect(mayMessage({ hasMessagedRift: true, optedOut: true })).toEqual({
      allowed: false,
      reason: "opted_out",
    });
  });

  it("allows replies to people who wrote first", () => {
    expect(mayMessage({ hasMessagedRift: true, optedOut: false })).toEqual({ allowed: true });
  });

  it("posts in groups only after private confirmation and only as a reply to a mention", () => {
    expect(mayPostInGroup({ confirmedByAdder: false, left: false }, true).allowed).toBe(false);
    expect(mayPostInGroup({ confirmedByAdder: true, left: false }, false)).toEqual({
      allowed: false,
      reason: "group_proactive",
    });
    expect(mayPostInGroup({ confirmedByAdder: true, left: true }, true).allowed).toBe(false);
    expect(mayPostInGroup({ confirmedByAdder: true, left: false }, true)).toEqual({
      allowed: true,
    });
  });
});

describe("OutboundPacer", () => {
  it("lets a short burst through, then spaces messages at the sustained rate", () => {
    const t = 0;
    const pacer = new OutboundPacer({
      perMinute: 6,
      burst: 2,
      jitterMs: [0, 0],
      now: () => t,
      random: () => 0,
    });
    expect(pacer.reserve()).toBe(0);
    expect(pacer.reserve()).toBe(0);
    expect(pacer.reserve()).toBe(10_000);
    expect(pacer.reserve()).toBe(20_000);
  });

  it("refills over time and adds jitter", () => {
    let t = 0;
    const pacer = new OutboundPacer({
      perMinute: 60,
      burst: 1,
      jitterMs: [500, 1500],
      now: () => t,
      random: () => 0.5,
    });
    expect(pacer.reserve()).toBe(1000);
    t = 1000;
    expect(pacer.reserve()).toBe(1000);
  });

  it("caps proactive messages per day", () => {
    expect(withinProactiveCap(2, 3)).toBe(true);
    expect(withinProactiveCap(3, 3)).toBe(false);
  });
});

describe("OutboundGate", () => {
  it("checks reply-first again after a pacer wait, with the message's key (OT-002)", async () => {
    const asked: Array<string | undefined> = [];
    let optedOut = false;
    const gate = new OutboundGate({
      canMessage: async (_t, key) => {
        asked.push(key);
        return optedOut ? { allowed: false, reason: "opted_out" } : { allowed: true };
      },
      pacer: { reserve: () => 1_000 } as unknown as OutboundPacer,
      sleep: async () => {
        optedOut = true; // STOP lands while the message waits for its slot
      },
    });
    const wired: string[] = [];
    const wire = async (_t: unknown, text: string) => (wired.push(text), { messageId: "x" });
    await expect(
      gate.send(
        { channel: "whatsapp", shard: 0, to: "+99955550001" },
        { text: "Reminder" },
        "k1",
        wire,
      ),
    ).rejects.toMatchObject({ name: "ReplyFirstViolation" });
    expect(asked).toEqual(["k1", "k1"]);
    expect(wired).toEqual([]);
  });
});

// libphonenumber's published example numbers, not real people (AGENTS.md).
describe("phone numbers (conventions §2)", () => {
  it("defaults to Singapore and honours explicit country codes", () => {
    expect(toE164("8123 4567")).toBe("+6581234567");
    expect(toE164("81234 56789", "IN")).toBe("+918123456789");
    expect(toE164("+91 81234 56789")).toBe("+918123456789");
  });

  it("rejects invalid numbers", () => {
    expect(toE164("12345")).toBeNull();
  });

  it("maps WhatsApp JIDs and back", () => {
    expect(jidToE164("6581234567@s.whatsapp.net")).toBe("+6581234567");
    expect(jidToE164("6581234567:12@s.whatsapp.net")).toBe("+6581234567");
    expect(jidToE164("120363000000000000@g.us")).toBeNull();
    expect(e164ToJid("+6581234567")).toBe("6581234567@s.whatsapp.net");
    expect(() => e164ToJid("81234567")).toThrow(TypeError);
  });
});

describe("whatsAppFormatting", () => {
  it("turns markdown into WhatsApp formatting", () => {
    expect(
      whatsAppFormatting(
        "## This week\n- **Swim** on Fri\n- ~~Ballet~~ moved\nSee [the page](https://p.rift.example.com/p/abc)",
      ),
    ).toBe(
      "*This week*\n• *Swim* on Fri\n• ~Ballet~ moved\nSee the page (https://p.rift.example.com/p/abc)",
    );
  });

  it("leaves WhatsApp formatting, plain asterisks and code blocks alone", () => {
    const text = "*Already bold* and 5 * 3\n```\n**raw**\n- item\n```";
    expect(whatsAppFormatting(text)).toBe(text);
  });

  it("is applied when rendering a message", () => {
    expect(renderWhatsApp({ text: "**Done**", footer: "Saved: x." })).toBe("*Done*\n\nSaved: x.");
  });
});

describe("timeZoneForNumber", () => {
  it("guesses single-zone countries and declines multi-zone ones", () => {
    expect(timeZoneForNumber("+918123456789")).toBe("Asia/Kolkata");
    expect(timeZoneForNumber("+6581234567")).toBe("Asia/Singapore");
    expect(timeZoneForNumber("+12015550123")).toBeNull();
    expect(timeZoneForNumber("+99912345678")).toBeNull();
  });
});

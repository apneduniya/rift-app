import { describe, expect, it } from "vitest";
import { scriptReply } from "./setup-script.js";

const links = {
  setupUrl: "https://otie.example.com/start",
  supportEmail: "help@otie.example.com",
};
const say = (text: string, n = 1, hasMedia = false) =>
  scriptReply({ kind: "new" }, { text, hasMedia }, links, n);

describe("setup script (no model, ADR-0005 §0)", () => {
  it("welcomes a first message with the setup link and three options", () => {
    const r = scriptReply({ kind: "new" }, { text: "what is this", hasMedia: false }, links, 0);
    expect(r?.text).toContain(links.setupUrl);
    expect(r?.choices?.map((c) => c.label)).toEqual([
      "How does it work?",
      "What can you do?",
      "Talk to a person",
    ]);
  });

  it("answers the numbered options and keywords", () => {
    expect(say("1")?.text).toContain("Anthropic");
    expect(say("What can you do?")?.text).toContain("this week");
    expect(say("3")?.text).toContain(links.supportEmail);
    expect(say("send me the link")?.text).toContain(links.setupUrl);
  });

  it("does not mistake words inside other words", () => {
    expect(say("which one is this")?.text).not.toContain("Hi, I'm Otie");
  });

  it("handles media and off-script questions without a model", () => {
    expect(say("", 1, true)?.text).toContain("voice notes");
    expect(say("what's the weather", 1)?.text).toContain("once setup is done");
    expect(say("what's the weather", 2)?.text).toContain('Say "link"');
  });

  it("sends a signed-out user straight to the reconnect link", () => {
    const r = scriptReply(
      { kind: "needs_ai", firstName: null, reconnectUrl: "https://otie.example.com/c/abc" },
      { text: "hi", hasMedia: false },
      links,
      0,
    );
    expect(r?.text).toContain("https://otie.example.com/c/abc");
    expect(r?.text).not.toContain(links.setupUrl);
  });

  it("nudges linked users without an AI plan to connect one", () => {
    const r = scriptReply(
      { kind: "needs_ai", firstName: "Priya" },
      { text: "hi", hasMedia: false },
      links,
      0,
    );
    expect(r?.text).toBe(
      `Hi Priya. I need your AI account connected before I can help. It takes about a minute: ${links.setupUrl}`,
    );
  });

  it("sends a linked person who hasn't finished setup back to sign-in, whatever they say", () => {
    const state = { kind: "needs_setup", resumeUrl: "https://otie.example.com/signin" } as const;
    expect(scriptReply(state, { text: "hi", hasMedia: false }, links, 0)?.text).toBe(
      "Your number is linked. Finish setting up in your browser and I'm ready: https://otie.example.com/signin",
    );
    expect(scriptReply(state, { text: "", hasMedia: true }, links, 1)?.text).toContain(
      "https://otie.example.com/signin",
    );
  });

  it("stops after 20 replies a day", () => {
    expect(say("hello", 20)?.text).toContain("tomorrow");
    expect(say("hello", 21)).toBeNull();
  });
});

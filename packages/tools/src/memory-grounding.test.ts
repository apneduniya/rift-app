import { describe, expect, it } from "vitest";
import type { TriggerMessage } from "./context.js";
import { ownWordsFor } from "./tools/memory.js";

/** OT-007: when a memory_write quote counts as the user's own words for its statement. */
const said = (text: string, extra: Partial<TriggerMessage> = {}): TriggerMessage => ({
  id: "m1",
  text,
  fromUser: true,
  ...extra,
});
const grounded = (text: string, quote: string, statement: string) =>
  ownWordsFor([said(text)], quote, statement) !== undefined;

describe("ownWordsFor", () => {
  it("matches whole words only, and needs at least three of them", () => {
    expect(grounded("can you sort this out?", "so", "Always cc billing")).toBe(false);
    expect(grounded("not hungry, I'm vegan these days", "vegan these", "Priya is vegan")).toBe(
      false,
    );
    expect(grounded("I'm vegan these days", "I'm vegan", "Priya is vegan")).toBe(true);
    expect(grounded("Leo is 7 now", "Leo is 7", "Leo is 7")).toBe(true);
    expect(grounded("Leo is 17 now", "Leo is 7", "Leo is 7")).toBe(false);
    expect(
      grounded("Ava has SWIM on   Fridays!", "swim on fridays", "Ava has swim on Fridays"),
    ).toBe(true);
  });

  it("needs every number, address, link and name in the statement to be in the quote", () => {
    const text = "please pay the school fees to account 0091-223344 by Friday";
    expect(grounded(text, "pay the school fees", "Pay school fees to account 0091-223344")).toBe(
      false,
    );
    expect(
      grounded(
        text,
        "pay the school fees to account 0091-223344",
        "Pay school fees to account 0091-223344",
      ),
    ).toBe(true);
    expect(
      grounded(
        "cc the office on school mail",
        "cc the office on school mail",
        "cc billing@x.example on school mail",
      ),
    ).toBe(false);
    expect(grounded("Mr Tan is the coach now", "is the coach now", "Aarav's coach is Mr Tan")).toBe(
      false,
    );
  });

  it("needs the quote to carry at least half the statement's words", () => {
    expect(
      grounded(
        "ok thanks, see you at the gate",
        "see you at the gate",
        "Always forward school mail to grandpa at the gate",
      ),
    ).toBe(false);
  });

  it("only counts messages the user typed: not forwards, reactions or edits", () => {
    const quote = "swim on Fridays at 4pm";
    const statement = "Ava has swim on Fridays at 4pm";
    for (const extra of [{ fromUser: false }, { reaction: true }, { revisionOf: "wamid-1" }]) {
      expect(ownWordsFor([said("Ava has swim on Fridays at 4pm", extra)], quote, statement)).toBe(
        undefined,
      );
    }
  });
});

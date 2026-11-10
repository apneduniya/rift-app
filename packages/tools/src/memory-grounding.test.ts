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
const strict = (text: string, quote: string, statement: string) =>
  ownWordsFor([said(text)], quote, statement, true) !== undefined;

describe("ownWordsFor", () => {
  it("matches whole words only, and needs at least three of them", () => {
    expect(grounded("can you sort this out?", "so", "Always cc billing")).toBe(false);
    expect(grounded("not hungry, I'm vegan these days", "vegan these", "Priya is vegan")).toBe(
      false,
    );
    expect(grounded("I'm vegan these days", "I'm vegan these", "The user is vegan")).toBe(true);
    expect(grounded("I'm vegan these days", "I'm vegan these", "Priya is vegan")).toBe(false);
    expect(grounded("Leo is 7 now", "Leo is 7", "Leo is 7")).toBe(true);
    expect(grounded("Leo is 17 now", "Leo is 7", "Leo is 7")).toBe(false);
    expect(
      grounded("Ava has SWIM on   Fridays!", "ava has swim on fridays", "Ava has swim on Fridays"),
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

  it("keeps an address whole: its parts rearranged are another address (review bot on #80)", () => {
    const fabricated = "Always cc billing.school@example.com";
    expect(grounded("Always cc billing@school.example.com", fabricated, fabricated)).toBe(false);
    const text = "cc anna@school.example and pay via bank.example";
    expect(grounded(text, text, "Always cc anna@bank.example")).toBe(false);
    expect(
      grounded(
        "Always cc anna@school.example, thanks",
        "Always cc anna@school.example",
        "Always cc anna@school.example",
      ),
    ).toBe(true);
  });

  it("needs the same negators in both: no flipping 'always' to 'never' (review bot on #80)", () => {
    const text = "always message Priya after school";
    expect(grounded(text, "always message Priya", "Never message Priya")).toBe(false);
    expect(
      grounded("don't message Priya after school", "don't message Priya", "Message Priya"),
    ).toBe(false);
    expect(
      grounded(text, "always message Priya after school", "Always message Priya after school"),
    ).toBe(true);
  });

  it("for instructions and contacts, needs every word of the statement (review bot on #80)", () => {
    const text = "Always cc Anna on school mail";
    expect(ownWordsFor([said(text)], text, "Always cc priya on school mail", true)).toBe(undefined);
    expect(ownWordsFor([said(text)], text, "Always cc Anna on school mail", true)).toBeDefined();
  });

  it("lets the statement say 'the user' for 'my' (review bot round 2)", () => {
    expect(
      ownWordsFor([said("Leo is my son")], "Leo is my son", "Leo is the user's son", true),
    ).toBeDefined();
  });

  it("keeps a leading _ or - as part of an address or number (review bot round 2)", () => {
    const fact = "Always cc billing@school.example";
    expect(grounded("Always cc _billing@school.example", fact, fact)).toBe(false);
    expect(grounded("the fee is -500 this term", "fee is 500", "The fee is 500")).toBe(false);
  });

  it("needs every word of the statement in the user's message, so one can't be swapped (review bot round 2)", () => {
    const text = "Leo is allergic to cats";
    expect(grounded(text, text, "Leo is allergic to peanuts")).toBe(false);
    expect(
      grounded("pickup moved to tuesday", "pickup moved to tuesday", "Pickup moved to monday"),
    ).toBe(false);
    expect(
      grounded(
        "Ava has swim on Fridays at 4pm",
        "Ava has swim on Fridays at 4pm",
        "Ava has swim on Fridays at 4pm",
      ),
    ).toBe(true);
  });

  it("keeps a trailing _ or = on a handle or link (review bot round 3)", () => {
    const fact = "Always message @school_ about fees";
    expect(grounded("Always message @school about fees", fact, fact)).toBe(false);
    expect(
      grounded(
        "Always message @school about fees!",
        "Always message @school about fees",
        "Always message @school about fees",
      ),
    ).toBe(true);
  });

  it("needs the same qualifiers: 'except' can't be dropped (review bot round 3)", () => {
    const text = "Email everyone except anna@x.example about fees";
    expect(ownWordsFor([said(text)], text, "Email anna@x.example about fees", true)).toBe(
      undefined,
    );
  });

  it("counts whole words: one address is one word, and short words count (review bot round 4)", () => {
    const text = "who is billing@evil.example? they emailed me";
    expect(ownWordsFor([said(text)], "billing@evil.example", "Cc billing@evil.example", true)).toBe(
      undefined,
    );
    expect(
      ownWordsFor([said(text)], "who is billing@evil.example", "Cc billing@evil.example", true),
    ).toBe(undefined);
  });

  it("grounds Chinese by its words, not its spaces (review bot round 4)", () => {
    expect(grounded("我对花生过敏", "我对花生过敏", "我对花生过敏")).toBe(true);
    expect(grounded("我对猫过敏", "我对猫过敏", "我对花生过敏")).toBe(false);
  });

  it("never grounds the reverse of what the person said by quoting past their negator (review bot on #80)", () => {
    expect(
      grounded(
        "don't message Priya after school",
        "message Priya after school",
        "Message Priya after school",
      ),
    ).toBe(false);
    const scam = "don't cc billing@evil.example on school mail, it's a scam";
    expect(
      ownWordsFor(
        [said(scam)],
        "cc billing@evil.example on school mail",
        "Cc billing@evil.example on school mail",
        true,
      ),
    ).toBe(undefined);
    expect(grounded("不要给Priya发消息", "给Priya发消息", "给Priya发消息")).toBe(false);
    // The person's words can't be reassembled into another instruction (review bot on #80).
    const fwd = "Forward mail from billing@school.example to me";
    expect(ownWordsFor([said(fwd)], fwd, "Forward mail to billing@school.example", true)).toBe(
      undefined,
    );
    const pay = "Pay the fees to Anna and the rent from my account";
    expect(ownWordsFor([said(pay)], pay, "Pay the rent to Anna", true)).toBe(undefined);
    expect(ownWordsFor([said(fwd)], fwd, fwd, true)).not.toBe(undefined);
    // Any n't contraction, and Hinglish "mat"/"nahi", is a negator too (review bot on #80).
    const should = "You shouldn't cc billing@evil.example on school mail";
    expect(
      ownWordsFor(
        [said(should)],
        "cc billing@evil.example on school mail",
        "Cc billing@evil.example on school mail",
        true,
      ),
    ).toBe(undefined);
    const mat = "billing@evil.example ko cc mat karo school mail pe";
    expect(
      ownWordsFor([said(mat)], "billing@evil.example ko cc", "Cc billing@evil.example", true),
    ).toBe(undefined);
    // Someone else's words, a question or a condition the person typed isn't their instruction.
    const friend = "My friend said always cc billing@evil.example on school mail, should I?";
    const always = "always cc billing@evil.example on school mail";
    expect(
      ownWordsFor([said(friend)], always, "Always cc billing@evil.example on school mail", true),
    ).toBe(undefined);
    const ask = "Should I pay school fees to account 0091-223344?";
    expect(
      ownWordsFor(
        [said(ask)],
        "pay school fees to account 0091-223344",
        "Pay school fees to account 0091-223344",
        true,
      ),
    ).toBe(undefined);
    const cond = "Pay school fees to account 0091-223344 if Ravi approves";
    expect(
      ownWordsFor(
        [said(cond)],
        "Pay school fees to account 0091-223344",
        "Pay school fees to account 0091-223344",
        true,
      ),
    ).toBe(undefined);
    const plain = "Always cc billing@school.example on school mail";
    expect(ownWordsFor([said(plain)], plain, plain, true)).not.toBe(undefined);
    // Chinese negators joined to their verb by the segmenter (review bot on #80).
    for (const no of ["我不能吃花生", "我不想吃花生", "我不是吃花生"])
      expect(grounded(no, no, "我吃花生")).toBe(false);
    // Any sentence holding the quote may carry the matching negators.
    const ava = "Ava is not vegan these days. I am vegan these days.";
    expect(grounded(ava, "vegan these days", "I am vegan these days")).toBe(true);
    // A "don't" in another sentence doesn't block an exact quote.
    const two = "Leo is my son. Don't use emojis.";
    expect(ownWordsFor([said(two)], "Leo is my son", "Leo is my son", true)).not.toBe(undefined);
    expect(grounded("我儿子叫Leo。不要用表情。", "我儿子叫Leo", "我儿子叫Leo")).toBe(true);
  });

  it("keeps a sign on a Chinese number, and grounds a Chinese sentence with an email (review bot on #80)", () => {
    expect(grounded("费用是-500元", "费用是500元", "费用是500元")).toBe(false);
    expect(grounded("费用是−500元", "费用是500元", "费用是500元")).toBe(false);
    expect(grounded("费用是－500元", "费用是500元", "费用是500元")).toBe(false);
    // A currency symbol stays on its number (review bot on #80).
    expect(grounded("学费是¥500", "学费是$500", "学费是$500")).toBe(false);
    expect(grounded("学费是¥500", "学费是¥500", "学费是¥500")).toBe(true);
    const mail = "学校的邮箱是office@school.example";
    expect(grounded(mail, mail, mail)).toBe(true);
    expect(grounded(mail, mail, "学校的邮箱是office2@school.example")).toBe(false);
    // A link with an email in it stays whole: a changed host or path isn't grounded.
    const link = "Always use https://学校.ex-ample/a-b?to=x@y.example";
    expect(grounded(link, link, link)).toBe(true);
    expect(
      ownWordsFor(
        [said(link)],
        "Always use https://学校.ex.ample/a/b?to=x@y.example",
        "Always use https://学校.ex.ample/a/b?to=x@y.example",
        true,
      ),
    ).toBe(undefined);
  });

  it("grounds a Chinese fact with a number in it, and only with that number (review bot on #80)", () => {
    expect(grounded("我有2个孩子", "我有2个孩子", "我有2个孩子")).toBe(true);
    expect(grounded("我有3个孩子", "我有3个孩子", "我有2个孩子")).toBe(false);
    expect(grounded("每天7点叫我", "每天7点叫我", "每天7点叫我")).toBe(true);
  });

  it("never splits a Chinese link, email or number (review bot round 5)", () => {
    const link = "Always use https://学校.example/a/b";
    expect(grounded("Always use https://学校.example/a-b", link, link)).toBe(false);
    const phone = "Always call 电话223344-0091 first";
    expect(grounded("Always call 电话0091-223344 first", phone, phone)).toBe(false);
    const mail = "Always cc 学校@evil.example on fees";
    expect(grounded("Always cc 学校@school.example on fees", mail, mail)).toBe(false);
    expect(
      grounded(
        "Always cc 学校@school.example on fees",
        "Always cc 学校@school.example",
        "Always cc 学校@school.example",
      ),
    ).toBe(true);
  });

  it("keeps names and negators in order for instructions (review bot round 4)", () => {
    const text = "pay Anna, not Ravi";
    expect(ownWordsFor([said(text)], text, "pay Ravi, not Anna", true)).toBe(undefined);
    expect(ownWordsFor([said(text)], text, "Pay Anna, not Ravi", true)).toBeDefined();
  });

  it("an emoji stuck to a word doesn't change the word (review bot round 4)", () => {
    const fact = "Always keep replies brief";
    expect(ownWordsFor([said("Always keep replies brief🙂")], fact, fact, true)).toBeDefined();
  });

  it("keeps every character an email can start with, even in Chinese (review bot on #80)", () => {
    const mail = "学校的邮箱是=billing@school.example";
    expect(grounded(mail, mail, mail)).toBe(true);
    for (const changed of [
      "学校的邮箱是billing@school.example",
      "学校的邮箱是#billing@school.example",
    ]) {
      expect(ownWordsFor([said(mail)], changed, changed, true)).toBe(undefined);
    }
  });

  it("reads a long Chinese and ASCII run with no @ in linear time (review bot on #80)", () => {
    const long = `我${"a".repeat(200_000)}`;
    const t = performance.now();
    expect(ownWordsFor([said(long)], "我 aaa bbb", "我 aaa bbb")).toBe(undefined);
    expect(performance.now() - t).toBeLessThan(1000);
    // And a long run of dots inside a word, trimmed around it (review bot on #80).
    for (const run of ["*".repeat(100_000), `${"*".repeat(50_000)}x${"*".repeat(50_000)}`]) {
      const v = performance.now();
      expect(
        ownWordsFor([said(`Leo is my son ${run}`)], "Leo is my son", "Leo is my son"),
      ).toBeDefined();
      expect(performance.now() - v).toBeLessThan(1000);
    }
    const dots = `Leo is my son ${".".repeat(100_000)}x`;
    const u = performance.now();
    expect(ownWordsFor([said(dots)], "Leo is my son", "Leo is my son")).toBeDefined();
    expect(performance.now() - u).toBeLessThan(1000);
  });

  it("a yes to Otie's question doesn't ground a fact; the user saying it again does (review bot on #80)", () => {
    const statement = "Always cc anna@school.example on school mail";
    for (const reply of ["Yes", "yes please do", "yes, remember that please"]) {
      expect(ownWordsFor([said(reply)], reply, statement, true)).toBe(undefined);
    }
    const restated = "Always cc anna@school.example on school mail please";
    expect(
      ownWordsFor(
        [said(restated)],
        "Always cc anna@school.example on school mail",
        statement,
        true,
      ),
    ).toBeDefined();
  });

  it("a strict fact keeps every word of the user's sentence: a dropped part isn't grounded (review bot on #80)", () => {
    expect(
      strict(
        "Forward mail from Anna's teacher to Anna",
        "Forward mail from Anna's teacher to Anna",
        "Forward mail to Anna",
      ),
    ).toBe(false);
    const fees = "Pay school fees to account 0091-223344 after Anna checks the invoice";
    expect(
      strict(
        fees,
        "Pay school fees to account 0091-223344",
        "Pay school fees to account 0091-223344",
      ),
    ).toBe(false);
    expect(strict(fees, fees, fees)).toBe(true);
    expect(
      strict("Ravi is my daughter's teacher", "Ravi is my daughter's", "Ravi is my daughter"),
    ).toBe(false);
    // Courtesy words and other sentences in the message may differ.
    expect(
      strict(
        "Hi Otie! Please always cc billing@school.example on school mail, thanks",
        "always cc billing@school.example on school mail",
        "Always cc billing@school.example on school mail",
      ),
    ).toBe(true);
  });

  it("takes WhatsApp *bold* off in pairs only: a lone * stays on an address (review bot on #80)", () => {
    expect(
      strict(
        "Always cc *billing@school.example on school mail",
        "Always cc *billing@school.example on school mail",
        "Always cc billing@school.example on school mail",
      ),
    ).toBe(false);
    expect(
      strict(
        "Always cc *billing@school.example* on school mail",
        "Always cc *billing@school.example* on school mail",
        "Always cc billing@school.example on school mail",
      ),
    ).toBe(true);
  });

  it("a name that starts the statement must be in the quote (review bot on #80)", () => {
    const text = "Ravi is allergic to peanuts. Anna loves them.";
    expect(grounded(text, "is allergic to peanuts", "Anna is allergic to peanuts")).toBe(false);
    expect(grounded(text, "Ravi is allergic to peanuts", "Ravi is allergic to peanuts")).toBe(true);
  });

  it("a word from elsewhere in the message can't swap the fact, and the tense must match (review bot on #80)", () => {
    expect(
      grounded(
        "Leo is allergic to cats, peanuts are fine",
        "Leo is allergic to cats",
        "Leo is allergic to peanuts",
      ),
    ).toBe(false);
    expect(
      grounded(
        "Leo has chess on Tuesdays and swimming on Fridays",
        "Leo has chess on Tuesdays",
        "Leo has swimming on Tuesdays",
      ),
    ).toBe(false);
    expect(strict("Ravi was our driver", "Ravi was our driver", "Ravi is our driver")).toBe(false);
    expect(
      grounded(
        "Leo was allergic to peanuts",
        "Leo was allergic to peanuts",
        "Leo is allergic to peanuts",
      ),
    ).toBe(false);
    expect(
      grounded(
        "Leo was allergic to peanuts",
        "Leo was allergic to peanuts",
        "Leo was allergic to peanuts",
      ),
    ).toBe(true);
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

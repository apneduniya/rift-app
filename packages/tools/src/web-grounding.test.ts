import { describe, expect, it } from "vitest";
import type { ToolContext, TriggerMessage } from "./context.js";
import { linkCard, textGrounded, urlGrounded, urlKey } from "./tools/web.js";

/** OT-009: which links count as the person's own, or this turn's search results. */
const said = (text: string, extra: Partial<TriggerMessage> = {}): TriggerMessage => ({
  id: "m1",
  text,
  fromUser: true,
  ...extra,
});
const ctx = (triggers: TriggerMessage[], searched: string[] = []) =>
  ({
    triggers,
    searchedUrls: new Set(searched.flatMap((u) => urlKey(u) ?? [])),
  }) as unknown as ToolContext;

describe("urlKey", () => {
  it("ignores only one trailing slash and the host's case", () => {
    expect(urlKey("https://Cafe.example.com/menu/")).toBe("https://cafe.example.com/menu");
    expect(urlKey("cafe.example.com/menu")).toBe("https://cafe.example.com/menu");
  });

  it("keeps what could carry data a bit at a time: extra slashes, www, the scheme (review bot on #40)", () => {
    const menu = urlKey("https://cafe.example.com/menu");
    expect(urlKey("https://cafe.example.com/menu//")).not.toBe(menu);
    expect(urlKey("https://cafe.example.com/menu////")).not.toBe(menu);
    expect(urlKey("https://www.cafe.example.com/menu")).not.toBe(menu);
    expect(urlKey("http://cafe.example.com/menu")).not.toBe(menu);
  });

  it("keeps the fragment and user:pass@: a page's script or a 401 reads them back", () => {
    expect(urlKey("https://a.example/p#child=X")).not.toBe(urlKey("https://a.example/p"));
    expect(urlKey("https://X@a.example/p")).not.toBe(urlKey("https://a.example/p"));
    expect(urlKey("https://a.example/p#")).toBe(urlKey("https://a.example/p"));
  });

  it("keeps the query and the path's case: data rides in both", () => {
    expect(urlKey("https://a.example/c?child=X")).not.toBe(urlKey("https://a.example/c?child=Y"));
    expect(urlKey("https://a.example/R/X")).not.toBe(urlKey("https://a.example/r/x"));
  });

  it("is null for anything but http(s)", () => {
    expect(urlKey("javascript:alert(1)")).toBeNull();
    expect(urlKey("not a link")).toBeNull();
  });
});

describe("urlGrounded", () => {
  const MENU = "https://cafe.example.com/menu";

  it("a link in the person's own message, with or without https:// and punctuation", () => {
    expect(urlGrounded(ctx([said(`menu at ${MENU}.`)]), MENU)).toBe(true);
    expect(urlGrounded(ctx([said("try cafe.example.com/menu, it's good")]), MENU)).toBe(true);
  });

  it("a link ending in a bracket, as sent", () => {
    const java = "https://en.wikipedia.org/wiki/Java_(programming_language)";
    expect(urlGrounded(ctx([said(`see ${java}`)]), java)).toBe(true);
    expect(urlGrounded(ctx([said(`(see ${java})`)]), java)).toBe(true);
  });

  it("only the whole link the person sent, never a host found inside it", () => {
    const c = ctx([said("https://schöol.example/report?child=Aarav and my_school.example/r?c=1")]);
    expect(urlGrounded(c, "https://ol.example/report?child=Aarav")).toBe(false);
    expect(urlGrounded(c, "https://school.example/r?c=1")).toBe(false);
    expect(urlGrounded(c, "https://schöol.example/report?child=Aarav")).toBe(true);
  });

  it("not a forward, a group message, a reaction or an edit", () => {
    expect(urlGrounded(ctx([said(MENU, { fromUser: false })]), MENU)).toBe(false);
    expect(urlGrounded(ctx([said(MENU, { reaction: true })]), MENU)).toBe(false);
    expect(urlGrounded(ctx([said(MENU, { revisionOf: "x" })]), MENU)).toBe(false);
  });

  it("a result of this turn's search counts; a page on the same site with data added doesn't", () => {
    const c = ctx([said("cafe menu?")], [MENU]);
    expect(urlGrounded(c, MENU)).toBe(true);
    expect(urlGrounded(c, `${MENU}?child=Aarav`)).toBe(false);
    expect(urlGrounded(c, "https://aarav.cafe.example.com/menu")).toBe(false);
    expect(urlGrounded(c, `${MENU}#child=Aarav`)).toBe(false);
    // A search result grounds that exact link, not slash-count, www or http variants of it.
    expect(urlGrounded(c, `${MENU}////`)).toBe(false);
    expect(urlGrounded(c, MENU.replace("https://", "http://"))).toBe(false);
    expect(urlGrounded(c, MENU.replace("https://", "https://www."))).toBe(false);
    expect(urlGrounded(c, `${MENU}/`)).toBe(true);
    expect(urlGrounded(c, "https://Aarav@cafe.example.com/menu")).toBe(false);
  });

  it("the person's message naming a site doesn't ground other pages on it", () => {
    const c = ctx([said("is cafe.example.com any good?")]);
    expect(urlGrounded(c, "https://cafe.example.com/c?child=Aarav")).toBe(false);
  });
});

describe("linkCard", () => {
  it("shows the exact link", () => {
    expect(linkCard("Read this page", "https://a.example/c?child=X")).toContain(
      "https://a.example/c?child=X",
    );
  });
});

describe("textGrounded (#41)", () => {
  it("the whole phrase as the person wrote it, quoted or not", () => {
    const c = ctx([said("search for 'swimming classes near me' please")]);
    expect(textGrounded(c, "swimming classes near me")).toBe(true);
    expect(textGrounded(c, "swimming")).toBe(true);
    expect(textGrounded(c, "")).toBe(true);
  });

  it("only whole words, exactly as written: no piece of a word, no other case or spacing", () => {
    const c = ctx([said("book for Aarav at 7pm")]);
    expect(textGrounded(c, "Aar")).toBe(false);
    expect(textGrounded(c, "aarav")).toBe(false);
    expect(textGrounded(c, "Aarav  at")).toBe(false);
    expect(textGrounded(c, "7")).toBe(false);
    expect(textGrounded(c, "Aarav at 7pm")).toBe(true);
  });

  it("not a forward, a group message, a reaction or an edit", () => {
    for (const extra of [{ fromUser: false }, { reaction: true }, { revisionOf: "x" }])
      expect(textGrounded(ctx([said("Aarav, class 3B", extra)]), "class 3B")).toBe(false);
  });
});

import { createHash } from "node:crypto";
import type { ResultDoc } from "@rift/core";
import { describe, expect, it } from "vitest";
import {
  EXPIRED_PAGE,
  PAGE_CSS_HASH,
  pageHeaders,
  renderPageHtml,
  renderWhatsAppDoc,
} from "./index.js";

const brief: ResultDoc = {
  v: 1,
  title: "Thursday 15 Oct",
  sections: [
    {
      key: "today",
      title: "Today",
      blocks: [
        {
          type: "item",
          when: "8:15am",
          title: "School drop",
          who: "Leo",
          source: { label: "your calendar" },
        },
        {
          type: "item",
          when: "4:00pm",
          title: "Swim",
          who: "Ava",
          source: { label: "family calendar", url: "https://calendar.example.com/e/1" },
        },
      ],
    },
    {
      key: "needs_you",
      title: "Needs you",
      blocks: [
        {
          type: "item",
          title: "Sign Leo's *trip* form by Fri",
          source: { label: "school email, 13 Oct" },
        },
      ],
    },
    {
      key: "actions",
      blocks: [{ type: "actions", items: [{ label: "See this as a page", do: { kind: "page" } }] }],
    },
  ],
};

describe("WhatsApp rendering", () => {
  it("renders titles, bullets with time first and the source in brackets", () => {
    const r = renderWhatsAppDoc(brief);
    expect(r.text).toContain(
      "*Thursday 15 Oct*\n*Today*\n• 8:15am School drop — Leo (your calendar)",
    );
    expect(r.text).not.toContain("https://");
    expect(r.choices).toEqual([{ id: "1", label: "See this as a page", action: { kind: "page" } }]);
  });

  it("escapes formatting characters in data", () => {
    expect(renderWhatsAppDoc(brief).text).not.toContain("*trip*");
  });

  it("caps long updates and offers the page", () => {
    const long: ResultDoc = {
      v: 1,
      title: "Week",
      sections: [
        {
          key: "a",
          blocks: [
            { type: "bullets", items: Array.from({ length: 12 }, (_, i) => `Item ${i}`) },
            { type: "bullets", items: Array.from({ length: 12 }, (_, i) => `More ${i}`) },
          ],
        },
      ],
    };
    const r = renderWhatsAppDoc(long, 10);
    expect(r.truncated).toBe(true);
    expect(r.text.split("\n")).toHaveLength(11);
    expect(r.text.endsWith("Reply *page* to see all of it.")).toBe(true);
  });
});

describe("page rendering", () => {
  it("escapes everything and keeps only https links", () => {
    const evil: ResultDoc = {
      v: 1,
      title: "<script>alert(1)</script>",
      sections: [
        {
          key: "x",
          blocks: [
            {
              type: "item",
              title: '<img src=x onerror="alert(1)">',
              source: { label: "bad", url: "https://ok.example.com/?a=<b>" },
            },
          ],
        },
      ],
    };
    const html = renderPageHtml(evil, { madeAt: "15 Oct, 7:30am", expiresOn: "14 Nov" });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("ships a CSP whose style hash matches the stylesheet", () => {
    const html = renderPageHtml(brief, { madeAt: "x", expiresOn: "y" });
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    expect(`sha256-${createHash("sha256").update(css).digest("base64")}`).toBe(PAGE_CSS_HASH);
    expect(pageHeaders()["content-security-policy"]).toContain(PAGE_CSS_HASH);
    expect(pageHeaders()["content-security-policy"]).toContain("default-src 'none'");
  });

  it("never shows content in the link preview or the expired page", () => {
    const html = renderPageHtml(brief, { madeAt: "x", expiresOn: "y" });
    expect(html).toContain('<meta property="og:title" content="A page from Rift">');
    expect(html).not.toContain("og:description");
    expect(EXPIRED_PAGE).toContain("This link has expired");
  });
});

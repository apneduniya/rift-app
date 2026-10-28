import { describe, expect, it } from "vitest";
import { parseWhatsApp, plainWhatsApp, type Span } from "../src/shared/whatsapp-text.js";

/** A compact form to compare against: **b**, _i_, ~s~, `c`, ```m```, [link]. */
function flat(spans: Span[]): string {
  return spans
    .map((s) => {
      switch (s.kind) {
        case "text":
          return s.text;
        case "link":
          return `[${s.href}]`;
        case "code":
          return `\`${s.text}\``;
        case "mono":
          return `\`\`\`${s.text}\`\`\``;
        case "bold":
          return `**${flat(s.children)}**`;
        case "italic":
          return `_${flat(s.children)}_`;
        case "strike":
          return `~${flat(s.children)}~`;
      }
    })
    .join("");
}

const f = (text: string) => flat(parseWhatsApp(text));

describe("parseWhatsApp", () => {
  it("formats bold, italic, strike and inline code", () => {
    expect(f("*Swim* moved to _Friday_, ~Thursday~ is off. Code `AB12`.")).toBe(
      "**Swim** moved to _Friday_, ~Thursday~ is off. Code `AB12`.",
    );
  });

  it("nests formatting", () => {
    expect(f("*_very_ important*")).toBe("**_very_ important**");
    expect(f("_*both*_")).toBe("_**both**_");
  });

  it("leaves markers inside words, around spaces and across lines alone", () => {
    expect(f("snake_case_name and 5*3*2")).toBe("snake_case_name and 5*3*2");
    expect(f("* not bold *")).toBe("* not bold *");
    expect(f("*one\ntwo*")).toBe("*one\ntwo*");
    expect(f("**")).toBe("**");
  });

  it("keeps a monospace block as it is", () => {
    expect(f("Run ```*this* _as is_``` now")).toBe("Run ```*this* _as is_``` now");
  });

  it("links URLs without formatting their underscores", () => {
    expect(f("Open https://otie.example/p/a_b_c?x=*y* now.")).toBe(
      "Open [https://otie.example/p/a_b_c?x=*y*] now.",
    );
    expect(f("See www.example.com, then *reply*")).toBe(
      "See [https://www.example.com], then **reply**",
    );
  });

  it("formats a single character and punctuation after the marker", () => {
    expect(f("Pick *1*, *2* or *3*!")).toBe("Pick **1**, **2** or **3**!");
  });

  it("gives the chat list the text without markers", () => {
    expect(plainWhatsApp("Done. Code `AB12` *saved* at https://x.example/a_b")).toBe(
      "Done. Code AB12 saved at https://x.example/a_b",
    );
  });
});

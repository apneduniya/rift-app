import { describe, expect, it } from "vitest";
import { documentsOf } from "./turn.js";

describe("the documents a Codex turn gets (ADR-0014 gap)", () => {
  it("lists saved documents by their inbox path, and nothing else", () => {
    const sentAt = new Date();
    const media = [
      { kind: "document", state: "saved", path: "inbox/a.pdf" },
      { kind: "document", state: "saved", path: "inbox/b.docx.md" },
      { kind: "document", state: "rejected", reason: "too_big" },
      { kind: "document", fileName: "c.pptx" },
      { kind: "image", state: "saved", path: "inbox/d.jpg" },
      { kind: "document", state: "saved", path: "../../etc/passwd" },
    ];
    expect(documentsOf([{ media, sentAt }])).toEqual(["inbox/a.pdf", "inbox/b.docx.md"]);
  });

  it("goes by the saved file, so a photo sent as a document isn't read as text (review bot on #117)", () => {
    const sentAt = new Date();
    const media = [
      { kind: "document", state: "saved", path: "inbox/a.jpg" },
      { kind: "document", state: "saved", path: "inbox/b.docx" },
      { kind: "document", state: "saved", path: "inbox/c.csv" },
      { kind: "document", state: "saved", path: "inbox/d.txt" },
      { kind: "document", state: "saved", path: "inbox/e.md" },
    ];
    expect(documentsOf([{ media, sentAt }])).toEqual(["inbox/c.csv", "inbox/d.txt", "inbox/e.md"]);
  });

  it("sends no more than the box takes in one turn (10), so a big batch doesn't fail the turn", () => {
    const sentAt = new Date();
    const media = Array.from({ length: 14 }, (_, i) => ({
      kind: "document",
      state: "saved",
      path: `inbox/${i}.pdf`,
    }));
    expect(documentsOf([{ media, sentAt }])).toHaveLength(10);
  });
});

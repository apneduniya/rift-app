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
});

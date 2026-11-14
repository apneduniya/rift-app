import { describe, expect, it } from "vitest";
import { baseMime, checkMedia, clock, INBOX_NAME, inboxName, MEDIA_EXTENSIONS } from "./media.js";

const ID = "01a12c9a-3c49-7125-be96-9a19350e659b";

describe("media limits (ADR-0014)", () => {
  it("accepts voice notes, photos and PDFs within the limits", () => {
    expect(checkMedia({ kind: "audio", mimeType: "audio/ogg; codecs=opus", seconds: 42 })).toEqual({
      ok: true,
      class: "audio",
      ext: "ogg",
    });
    expect(checkMedia({ kind: "image", mimeType: "image/jpeg", bytes: 2_000_000 })).toMatchObject({
      ok: true,
      ext: "jpg",
    });
    expect(checkMedia({ kind: "document", mimeType: "application/pdf", pages: 50 })).toMatchObject({
      ok: true,
      class: "pdf",
    });
  });

  it("rejects notes over 10 minutes, oversized files and long PDFs", () => {
    expect(checkMedia({ kind: "audio", mimeType: "audio/ogg", seconds: 601 })).toEqual({
      ok: false,
      reason: "too_long",
    });
    expect(checkMedia({ kind: "audio", mimeType: "audio/ogg", seconds: 600 }).ok).toBe(true);
    expect(
      checkMedia({ kind: "image", mimeType: "image/png", bytes: 10 * 1024 * 1024 + 1 }),
    ).toEqual({ ok: false, reason: "too_big" });
    expect(checkMedia({ kind: "document", mimeType: "application/pdf", pages: 51 })).toEqual({
      ok: false,
      reason: "too_many_pages",
    });
  });

  it("opens plain-text documents: by type, or by a .md, .txt or .csv name with a generic type (OT-108)", () => {
    expect(checkMedia({ kind: "document", mimeType: "text/markdown", bytes: 7_000 })).toEqual({
      ok: true,
      class: "text",
      ext: "md",
    });
    expect(checkMedia({ kind: "document", mimeType: "text/plain" })).toMatchObject({ ext: "txt" });
    expect(
      checkMedia({
        kind: "document",
        mimeType: "application/octet-stream",
        fileName: "Plan v19.md",
      }),
    ).toMatchObject({ ok: true, class: "text", ext: "md" });
    expect(
      checkMedia({ kind: "document", mimeType: "application/octet-stream", fileName: "list.CSV" }),
    ).toMatchObject({ ok: true, ext: "csv" });
    expect(
      checkMedia({ kind: "document", mimeType: "text/plain", bytes: 1024 * 1024 + 1 }),
    ).toEqual({ ok: false, reason: "too_big" });
    // A name never makes a binary type text, and other documents stay unopened.
    expect(
      checkMedia({ kind: "document", mimeType: "application/zip", fileName: "notes.md" }).ok,
    ).toBe(false);
    // Word and Excel are opened natively now, converted in the box (ADR-0037 §8).
    expect(
      checkMedia({ kind: "document", mimeType: "application/octet-stream", fileName: "a.docx" }),
    ).toEqual({ ok: true, class: "office", ext: "docx" });
    expect(
      checkMedia({
        kind: "document",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    ).toEqual({ ok: true, class: "office", ext: "xlsx" });
    expect(
      checkMedia({ kind: "document", mimeType: "application/octet-stream", fileName: "a.pptx" }),
    ).toEqual({ ok: false, reason: "unsupported" });
  });

  it("never matches an inherited property for a sender-chosen type (review bot on #113)", () => {
    for (const mimeType of ["constructor", "toString", "__proto__", "hasOwnProperty"])
      expect(checkMedia({ kind: "document", mimeType, fileName: "x.docx" })).toEqual({
        ok: false,
        reason: "unsupported",
      });
  });

  it("leaves video, stickers and unknown types as markers", () => {
    for (const m of [
      { kind: "video", mimeType: "video/mp4" },
      { kind: "sticker", mimeType: "image/webp" },
      { kind: "document", mimeType: "application/zip" },
      { kind: "image", mimeType: "image/heic" },
    ])
      expect(checkMedia(m)).toEqual({ ok: false, reason: "unsupported" });
  });

  it("names inbox files by Rift's message id only", () => {
    expect(inboxName(ID, "ogg")).toBe(`${ID}.ogg`);
    expect(inboxName(ID, "jpg", 2)).toBe(`${ID}-2.jpg`);
    expect(INBOX_NAME.test(inboxName(ID, "pdf"))).toBe(true);
    for (const bad of ["../x.ogg", `${ID}.ogg/..`, `${ID}`, `a/${ID}.ogg`, `${ID}.ogg.sh`])
      expect(INBOX_NAME.test(bad)).toBe(false);
    expect(MEDIA_EXTENSIONS.get("ogg")).toBe("audio");
    expect(MEDIA_EXTENSIONS.get("sh")).toBeUndefined();
  });

  it("formats lengths and mime types", () => {
    expect(clock(42)).toBe("0:42");
    expect(clock(600)).toBe("10:00");
    expect(baseMime("Audio/OGG; codecs=opus")).toBe("audio/ogg");
  });
});

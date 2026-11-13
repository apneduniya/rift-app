import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import yazl from "yazl";
import { createBoxAgent } from "./server.js";
import type { TranscribeResult } from "./transcriber.js";

const TOKEN = "test-only-box-agent-token-0123";
const root = mkdtempSync(join(tmpdir(), "box-media-"));
const MEMBER = "01a12c9a-3c49-7125-be96-9a19350e0001";
const GROUP = "01a12c9a-3c49-7125-be96-9a19350e0002";
const MSG = "01a12c9a-3c49-7125-be96-9a19350e0003";

const transcribed: string[] = [];
const server = createBoxAgent({
  token: TOKEN,
  workspaceRoot: root,
  drivers: () => ({}),
  keepAliveMs: 20,
  transcriber: {
    pending: 0,
    transcribe: async (file): Promise<TranscribeResult> => {
      transcribed.push(file);
      await new Promise((r) => setTimeout(r, 60));
      return { status: "ok", text: "swim on Tuesday", language: "en", seconds: 42 };
    },
  },
});
let base = "";
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const upload = (folder: string, name: string, body: Buffer | string, token = TOKEN) =>
  fetch(
    `${base}/media/upload?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body,
    },
  );

const transcribe = (name: string) =>
  fetch(`${base}/media/transcribe`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ folder: `members/${MEMBER}`, name }),
  });

describe("box agent media (ADR-0014 as built)", () => {
  it("stores an upload in the member's inbox, 0600", async () => {
    const res = await upload(`members/${MEMBER}`, `${MSG}.jpg`, JPEG);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: `inbox/${MSG}.jpg`, bytes: JPEG.length });
    const file = join(root, "members", MEMBER, "inbox", `${MSG}.jpg`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("puts group media in the group's own folder", async () => {
    expect((await upload(`groups/${GROUP}`, `${MSG}.pdf`, "%PDF-1.7\n…")).status).toBe(200);
    expect(existsSync(join(root, "groups", GROUP, "inbox", `${MSG}.pdf`))).toBe(true);
  });

  it("answers only the box manager", async () => {
    expect((await upload(`members/${MEMBER}`, `${MSG}.jpg`, JPEG, "x".repeat(30))).status).toBe(
      401,
    );
  });

  it("never lets a name or folder escape the inbox", async () => {
    const bad: Array<[string, string]> = [
      [`members/${MEMBER}`, "../../../evil.jpg"],
      [`members/${MEMBER}`, `${MSG}.sh`],
      [`members/${MEMBER}`, `${MSG}.jpg/../../x.jpg`],
      [`members/../accounts`, `${MSG}.jpg`],
      [`accounts/${MEMBER}`, `${MSG}.jpg`],
      [`members/${MEMBER}/inbox`, `${MSG}.jpg`],
      ["members/not-a-uuid", `${MSG}.jpg`],
    ];
    for (const [folder, name] of bad) expect((await upload(folder, name, JPEG)).status).toBe(400);
    expect(existsSync(join(root, "accounts"))).toBe(false);
  });

  it("refuses symlinked inboxes", async () => {
    const other = "01a12c9a-3c49-7125-be96-9a19350e0009";
    mkdirSync(join(root, "members", other), { recursive: true });
    symlinkSync(tmpdir(), join(root, "members", other, "inbox"));
    expect((await upload(`members/${other}`, `${MSG}.jpg`, JPEG)).status).toBe(400);
  });

  it("stores a text document only if it is UTF-8 text (OT-108)", async () => {
    const at = `members/${MEMBER}`;
    expect((await upload(at, `${MSG}-4.md`, "# Plan\n\nDemo day: 14 Nov ✓\n")).status).toBe(200);
    expect(
      (await upload(at, `${MSG}-5.txt`, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]))).status,
    ).toBe(415);
    expect((await upload(at, `${MSG}-6.csv`, Buffer.from([0x61, 0xff, 0x01, 0x02]))).status).toBe(
      415,
    );
    // Short notes count, and the whole file is checked, not only its start (review bot on #113).
    expect((await upload(at, `${MSG}-7.txt`, "Buy milk\n")).status).toBe(200);
    const late = Buffer.concat([Buffer.from("# A plain start, then\n"), Buffer.from([0, 0, 0xff])]);
    expect((await upload(at, `${MSG}-8.md`, late)).status).toBe(415);
  });

  it("stores Windows-1252 and UTF-16 text as UTF-8, so a resend isn't refused again (review bot on #113)", async () => {
    // Its own member, so the inbox check in the next test sees only its own files.
    const member = "01a12c9a-3c49-7125-be96-9a19350e0011";
    const at = `members/${member}`;
    const inbox = join(root, "members", member, "inbox");
    // Excel's Windows "CSV": é, £ and an en dash in Windows-1252.
    const excel = Buffer.from([
      ...Buffer.from("name,fee\nCaf"),
      0xe9,
      ...Buffer.from(","),
      0xa3,
      ...Buffer.from("40 "),
      0x96,
      ...Buffer.from(" term\n"),
    ]);
    expect((await upload(at, `${MSG}-1.csv`, excel)).status).toBe(200);
    expect(readFileSync(join(inbox, `${MSG}-1.csv`), "utf8")).toBe("name,fee\nCafé,£40 – term\n");
    // Notepad's UTF-16 with its byte-order mark, both byte orders.
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Sports day ✓\n", "utf16le")]);
    expect((await upload(at, `${MSG}-2.txt`, le)).status).toBe(200);
    expect(readFileSync(join(inbox, `${MSG}-2.txt`), "utf8")).toBe("Sports day ✓\n");
    const be = Buffer.from(le).swap16();
    expect((await upload(at, `${MSG}-3.txt`, be)).status).toBe(200);
    expect(readFileSync(join(inbox, `${MSG}-3.txt`), "utf8")).toBe("Sports day ✓\n");
    // UTF-8 is kept byte for byte; binary with a UTF-16 mark is still refused.
    expect((await upload(at, `${MSG}-4.md`, "Fee: £40\n")).status).toBe(200);
    expect(readFileSync(join(inbox, `${MSG}-4.md`))).toEqual(Buffer.from("Fee: £40\n"));
    const binary = Buffer.from([0xff, 0xfe, 0x01, 0x00, 0x02, 0x00]);
    expect((await upload(at, `${MSG}-5.txt`, binary)).status).toBe(415);
  });

  it("turns a Word upload into text next to it and points Otie at that; refuses a fake one (ADR-0037 §8)", async () => {
    const zip = new yazl.ZipFile();
    zip.addBuffer(
      Buffer.from(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Demo day: 14 Nov</w:t></w:r></w:p></w:body></w:document>',
      ),
      "word/document.xml",
    );
    zip.end();
    const chunks: Buffer[] = [];
    for await (const c of zip.outputStream) chunks.push(c as Buffer);
    const r = await upload(`members/${MEMBER}`, `${MSG}-9.docx`, Buffer.concat(chunks));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ path: `inbox/${MSG}-9.docx.md` });
    const inbox = join(root, "members", MEMBER, "inbox");
    expect(readFileSync(join(inbox, `${MSG}-9.docx.md`), "utf8")).toBe("Demo day: 14 Nov\n");
    // The same message again (a re-delivery) replaces the text instead of losing both files
    // (review bot on #116).
    const again = await upload(`members/${MEMBER}`, `${MSG}-9.docx`, Buffer.concat(chunks));
    expect(again.status).toBe(200);
    expect(readFileSync(join(inbox, `${MSG}-9.docx.md`), "utf8")).toBe("Demo day: 14 Nov\n");
    expect(readdirSync(inbox).filter((n) => n.includes(".upload-"))).toEqual([]);
    // A zip that isn't a Word document: refused, and nothing of it is left behind.
    const fake = new yazl.ZipFile();
    fake.addBuffer(Buffer.from("x"), "other.txt");
    fake.end();
    const parts: Buffer[] = [];
    for await (const c of fake.outputStream) parts.push(c as Buffer);
    expect((await upload(`members/${MEMBER}`, `${MSG}.docx`, Buffer.concat(parts))).status).toBe(
      415,
    );
    expect(readdirSync(inbox).filter((n) => n.startsWith(`${MSG}.docx`))).toEqual([]);
  });

  it("caps sizes per type and checks the content matches", async () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0xff);
    expect((await upload(`members/${MEMBER}`, `${MSG}-1.jpg`, big)).status).toBe(413);
    expect((await upload(`members/${MEMBER}`, `${MSG}-2.jpg`, "%PDF-1.7")).status).toBe(415);
    expect((await upload(`members/${MEMBER}`, `${MSG}-3.png`, "")).status).toBe(400);
    // Nothing half-written is left behind.
    const inbox = readdirSync(join(root, "members", MEMBER, "inbox"));
    expect(inbox.toSorted()).toEqual(
      [`${MSG}-4.md`, `${MSG}-7.txt`, `${MSG}-9.docx`, `${MSG}-9.docx.md`, `${MSG}.jpg`].toSorted(),
    );
  });

  it("transcribes a stored voice note, streaming keep-alives until the result", async () => {
    expect((await upload(`members/${MEMBER}`, `${MSG}.ogg`, "OggS…")).status).toBe(200);
    const res = await transcribe(`${MSG}.ogg`);
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string });
    expect(lines[0]).toEqual({ type: "queued", ahead: 0 });
    expect(lines.some((l) => l.type === "working")).toBe(true);
    expect(lines.at(-1)).toEqual({
      type: "result",
      status: "ok",
      text: "swim on Tuesday",
      language: "en",
      seconds: 42,
    });
    expect(transcribed).toEqual([join(root, "members", MEMBER, "inbox", `${MSG}.ogg`)]);
  });

  it("transcribes only audio that is there", async () => {
    expect((await transcribe(`${MSG}.jpg`)).status).toBe(400);
    expect((await transcribe(`${MSG}-4.ogg`)).status).toBe(404);
  });
});

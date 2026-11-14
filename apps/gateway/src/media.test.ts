import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BoxEndpoint } from "@rift/box-manager";
import type {
  ChannelAdapter,
  InboundEvent,
  MediaRef,
  OutboundMessage,
  SendTarget,
} from "@rift/channels";
import { uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, schema, withSystem, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { Gateway, RecentSenders } from "./gateway.js";
import { handOff, type MediaDeps, planMedia, withoutPending } from "./media.js";
import { MEDIA_REPLIES } from "./media-replies.js";

const MSG = "01a12c9a-3c49-7125-be96-9a19350e0003";
const voice: MediaRef = {
  kind: "audio",
  mimeType: "audio/ogg; codecs=opus",
  handle: "h1",
  voice: true,
};
const photo: MediaRef = { kind: "image", mimeType: "image/jpeg", handle: "h2", caption: "bill" };

/**
 * A stand-in box agent: stores uploads in memory and answers transcriptions with `answer`.
 * The real agent is tested in apps/box; this checks what the gateway sends and does with replies.
 */
const uploads = new Map<string, Buffer>();
let answer: Record<string, unknown> = {
  status: "ok",
  text: "swim Tue and Thu at 4",
  language: "en",
  seconds: 41.6,
};
const body = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) chunks.push(c);
  return Buffer.concat(chunks);
};
const box: Server = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", "http://box");
    if (req.headers["x-rift-box-token"] !== "t".repeat(32)) return res.writeHead(401).end();
    if (url.pathname === "/media/upload") {
      const data = await body(req);
      // A Word or Excel file it can't read (a password-protected one isn't a zip): 415.
      if (data.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])))
        return res.writeHead(415, { "content-type": "application/json" }).end('{"error":"x"}');
      const key = `${url.searchParams.get("folder")}/inbox/${url.searchParams.get("name")}`;
      uploads.set(key, data);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({ path: `inbox/${url.searchParams.get("name")}`, bytes: data.length }),
      );
    }
    if (url.pathname === "/media/transcribe") {
      await body(req);
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write(`${JSON.stringify({ type: "queued", ahead: 0 })}\n`);
      return res.end(`${JSON.stringify({ type: "result", ...answer })}\n`);
    }
    res.writeHead(404).end();
  })();
});
let endpoint: BoxEndpoint;
beforeAll(async () => {
  await new Promise<void>((r) => box.listen(0, "127.0.0.1", r));
  endpoint = {
    boxId: null,
    url: `http://127.0.0.1:${(box.address() as AddressInfo).port}`,
    token: "t".repeat(32),
    workspaceRoot: "/workspace",
  };
});

/** Waits (up to 2 s) for the detached media step. */
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};
const deps = (over: Partial<MediaDeps> = {}): MediaDeps => ({
  download: async () => Buffer.from("OggS fake opus"),
  box: async () => endpoint,
  ...over,
});
const job = (media: MediaRef[], text = "") => ({
  messageId: MSG,
  folder: "members/u1",
  text,
  media: planMedia(media, true),
  handles: media.map((m) => m.handle),
});

describe("planning attachments before download (ADR-0014)", () => {
  it("marks what Otie will open, rejects what is over a limit, leaves the rest as markers", () => {
    expect(planMedia([voice], true)).toEqual([
      { kind: "audio", mimeType: voice.mimeType, voice: true, state: "pending" },
    ]);
    expect(planMedia([{ ...voice, seconds: 601 }], true)[0]).toMatchObject({
      state: "rejected",
      reason: "too_long",
    });
    expect(planMedia([{ kind: "video", mimeType: "video/mp4", handle: "h" }], true)[0]).toEqual({
      kind: "video",
      mimeType: "video/mp4",
    });
    // Group chatter not addressed to Otie is never downloaded.
    expect(planMedia([voice], false)[0]?.state).toBeUndefined();
    // Never stores the channel handle.
    expect(planMedia([voice], true)[0]).not.toHaveProperty("handle");
    expect(withoutPending(planMedia([voice], true))[0]?.state).toBeUndefined();
  });
});

describe("handing attachments to the box", () => {
  it("stores a voice note in the turn folder's inbox and returns the transcript", async () => {
    const out = await handOff(job([voice]), deps());
    expect(uploads.get(`members/u1/inbox/${MSG}.ogg`)?.toString()).toBe("OggS fake opus");
    expect(out).toEqual({
      media: [
        {
          kind: "audio",
          mimeType: voice.mimeType,
          voice: true,
          state: "saved",
          path: `inbox/${MSG}.ogg`,
          bytes: 14,
          seconds: 42,
          language: "en",
        },
      ],
      text: "swim Tue and Thu at 4",
      answered: false,
    });
  });

  it("answers a note over 10 minutes with the split message, without downloading it", async () => {
    let downloads = 0;
    const out = await handOff(
      job([{ ...voice, seconds: 700 }]),
      deps({ download: async () => (downloads++, Buffer.from("x")) }),
    );
    expect(downloads).toBe(0);
    expect(out).toMatchObject({ reply: MEDIA_REPLIES.tooLong, answered: true });
  });

  it("answers the box's own long-note, failure and missing-whisper verdicts", async () => {
    answer = { status: "too_long", seconds: 650 };
    expect((await handOff(job([voice]), deps())).reply).toBe(MEDIA_REPLIES.tooLong);
    answer = { status: "timeout", seconds: 300 };
    expect((await handOff(job([voice]), deps())).reply).toBe(MEDIA_REPLIES.unclear);
    answer = { status: "unavailable" };
    expect((await handOff(job([voice]), deps())).reply).toBe(MEDIA_REPLIES.unclear);
    expect((await handOff(job([voice]), deps({ devHints: true }))).reply).toBe(
      MEDIA_REPLIES.devNoWhisper,
    );
    answer = { status: "ok", text: "swim Tue and Thu at 4", language: "en", seconds: 41.6 };
  });

  it("saves a photo for the turn and checks the real size, not the sender's", async () => {
    const out = await handOff(
      job([photo], "bill"),
      deps({ download: async () => Buffer.from([0xff, 0xd8, 0xff]) }),
    );
    expect(out).toMatchObject({
      media: [{ state: "saved", path: `inbox/${MSG}.jpg` }],
      answered: false,
    });
    expect(out.reply).toBeUndefined();
    const big = Buffer.alloc(10 * 1024 * 1024 + 1);
    const tooBig = await handOff(
      job([{ ...photo, caption: "" }]),
      deps({ download: async () => big }),
    );
    expect(tooBig).toMatchObject({
      media: [{ state: "rejected", reason: "too_big" }],
      reply: MEDIA_REPLIES.tooBig,
    });
  });

  it("gives up at the hand-off deadline (a box that never comes up)", async () => {
    const stuck = await handOff(
      job([voice]),
      deps({ box: () => new Promise<never>(() => {}), deadlineMs: 50 }),
    );
    expect(stuck).toMatchObject({
      media: [{ state: "failed", reason: "box" }],
      reply: MEDIA_REPLIES.unclear,
    });
  });

  it("marks a Word or Excel file the box can't read as unreadable, not a box failure (review bot on #116)", async () => {
    const xlsx: MediaRef = {
      kind: "document",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      handle: "h9",
      fileName: "fees.xlsx",
    };
    const locked = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(16)]);
    const out = await handOff(
      job([xlsx], "can you check this?"),
      deps({ download: async () => locked }),
    );
    expect(out.media).toMatchObject([{ state: "failed", reason: "unreadable" }]);
    // Sent with no caption, it gets the reply that asks for an unprotected copy, not a resend.
    const bare = await handOff(job([xlsx]), deps({ download: async () => locked }));
    expect(bare).toMatchObject({ reply: MEDIA_REPLIES.unreadable, answered: true });
  });

  it("never stays silent when the download or the box fails", async () => {
    const lost = await handOff(
      job([photo]),
      deps({ download: () => Promise.reject(new Error("expired")) }),
    );
    expect(lost).toMatchObject({
      media: [{ state: "failed", reason: "download" }],
      answered: true,
    });
    const noBox = await handOff(job([voice]), deps({ box: async () => null }));
    expect(noBox).toMatchObject({
      media: [{ state: "failed", reason: "box" }],
      reply: MEDIA_REPLIES.unclear,
    });
    // With words of its own the message still gets a turn, which sees the marker instead.
    const withText = await handOff(job([photo], "what's this?"), deps({ box: async () => null }));
    expect(withText).toMatchObject({ answered: false });
    expect(withText.reply).toBeUndefined();
  });
});

describe("gateway media step (ADR-0014 as built)", () => {
  const { db, pool } = createDatabase(inject("appUrl"));
  const MIRA = "+99955550011";
  let mira = "";
  const sent: Array<{ target: SendTarget; message: OutboundMessage }> = [];
  const enqueued: Array<[string, string, string | undefined]> = [];
  const needs: unknown[] = [];
  const adapter: ChannelAdapter = {
    kind: "whatsapp",
    start: async () => undefined,
    stop: async () => undefined,
    send: async (target, message) => (sent.push({ target, message }), { messageId: uuidv7() }),
    downloadMedia: async (handle) => Buffer.from(handle === "h2" ? [0xff, 0xd8, 0xff] : "OggS"),
  };
  const gateway = new Gateway({
    db,
    adapter,
    shard: 4,
    codeHashKey: "test-only-code-hash-key-0123456789ab",
    links: { setupUrl: "https://otie.example.com/start", supportEmail: "help@otie.example.com" },
    recentSenders: new RecentSenders(),
    riftNumber: "+99900000000",
    enqueueTurn: async (c, u, o) => void enqueued.push([c, u, o?.key]),
    presence: { setTimer: () => 0, clearTimer: () => undefined },
    media: {
      box: async (_user, need) => {
        needs.push(need);
        return endpoint;
      },
      devHints: false,
    },
  });
  beforeAll(async () => {
    const adminUrl = inject("adminUrl");
    mira = await seedUser(adminUrl, "Mira");
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), mira, MIRA],
      ],
    ]);
  });
  afterAll(async () => {
    await gateway.stop();
    await pool.end();
    await new Promise<void>((r) => box.close(() => r()));
  });
  const inbound = (id: string, media: MediaRef[], text = ""): InboundEvent => ({
    channel: "whatsapp",
    shard: 4,
    messageId: id,
    from: MIRA,
    addressedToRift: true,
    text,
    media,
    forwarded: false,
    receivedAt: new Date(),
  });
  const row = async (channelId: string) =>
    (
      await withUser(db, mira, (tx) =>
        tx.select().from(schema.messages).where(eq(schema.messages.channelMessageId, channelId)),
      )
    )[0];

  it("transcribes a voice note into the message, then starts a turn of its own", async () => {
    await gateway.onInbound(inbound("v1", [voice]));
    // Recorded pending first, so a turn already running stops before it.
    await until(() => enqueued.length > 0);
    const r = await row("v1");
    expect(r?.text).toBe("swim Tue and Thu at 4");
    expect(r?.media).toEqual([
      expect.objectContaining({ state: "saved", path: `inbox/${r?.id}.ogg`, seconds: 42 }),
    ]);
    expect(uploads.has(`members/${mira}/inbox/${r?.id}.ogg`)).toBe(true);
    expect(enqueued.at(-1)).toEqual([r?.conversationId, mira, `media:${r?.id}`]);
    expect(sent).toEqual([]);
    // A voice note asks the box manager for a size that fits transcription on a cold start.
    expect(needs.at(-1)).toEqual({ work: "transcription" });
  });

  it("asks to split a long note and starts no turn", async () => {
    const before = enqueued.length;
    await gateway.onInbound(inbound("v2", [{ ...voice, seconds: 900 }]));
    // The fixed reply goes through the outbox, so later turns see it in the history.
    for (let i = 0; i < 100 && sent.length === 0; i++) {
      await gateway.drainOutbox();
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(sent.at(-1)).toMatchObject({
      target: { to: MIRA },
      message: { text: MEDIA_REPLIES.tooLong, replyTo: "v2" },
    });
    expect((await row("v2"))?.addressedToRift).toBe(false);
    expect(enqueued.length).toBe(before);
  });

  it("fails an attachment a lost hand-off left pending and gives it a turn", async () => {
    // A message recorded pending whose hand-off never finished (the gateway restarted).
    await withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: "whatsapp",
        shard: 4,
        sender: MIRA,
        channelMessageId: "lost1",
        text: "",
        media: [{ kind: "audio", mimeType: "audio/ogg", voice: true, state: "pending" }],
        forwarded: false,
        addressedToRift: true,
        sentAt: new Date(Date.now() - 17 * 60_000),
      }),
    );
    expect(await gateway.sweepStaleMedia()).toBe(1);
    const r = await row("lost1");
    expect(r?.media).toEqual([expect.objectContaining({ state: "failed", reason: "timeout" })]);
    expect(enqueued.at(-1)).toEqual([r?.conversationId, mira, `media:${r?.id}`]);
    expect(await gateway.sweepStaleMedia()).toBe(0);
  });

  it("keeps a photo with a caption for the turn", async () => {
    const before = enqueued.length;
    await gateway.onInbound(inbound("p1", [photo], "bill"));
    await until(() => enqueued.length > before);
    const r = await row("p1");
    expect(r?.media).toEqual([
      expect.objectContaining({ state: "saved", path: `inbox/${r?.id}.jpg` }),
    ]);
    expect(r?.text).toBe("bill");
  });
});

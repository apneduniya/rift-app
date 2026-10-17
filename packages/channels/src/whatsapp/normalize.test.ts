import { cleanMessage, proto, type WAMessage } from "baileys";
import { describe, expect, it, vi } from "vitest";
import { isRevoke, mediaHandle, type NormalizeContext, normalizeWAMessage } from "./normalize.js";

// Fictional fixtures only (AGENTS.md): libphonenumber example numbers and made-up LIDs.
const RIFT_PN = "99912345678:3@s.whatsapp.net";
const RIFT_LID = "900000000000001@lid";
const USER_PN = "6581234567@s.whatsapp.net";
const USER_LID = "900000000000002@lid";
const GROUP = "120363000000000001@g.us";

const ctx = (overrides: Partial<NormalizeContext> = {}): NormalizeContext => ({
  shard: 0,
  self: { pn: RIFT_PN, lid: RIFT_LID },
  resolveLid: () => Promise.resolve(null),
  ...overrides,
});

const dm = (message: proto.IMessage, key: Partial<WAMessage["key"]> = {}): WAMessage => ({
  key: { remoteJid: USER_PN, fromMe: false, id: "MSG1", ...key },
  messageTimestamp: 1_790_000_000,
  message,
});

const inGroup = (message: proto.IMessage, key: Partial<WAMessage["key"]> = {}): WAMessage =>
  dm(message, { remoteJid: GROUP, participant: USER_PN, ...key });

describe("normalizeWAMessage: direct messages", () => {
  it("reads plain text and maps the sender to E.164", async () => {
    const event = await normalizeWAMessage(
      dm({ conversation: "Hi Rift! My code is ABCD-EFGH" }),
      ctx(),
    );
    expect(event).toEqual({
      channel: "whatsapp",
      shard: 0,
      messageId: "MSG1",
      from: "+6581234567",
      fromKind: "phone",
      addressedToRift: true,
      text: "Hi Rift! My code is ABCD-EFGH",
      media: [],
      forwarded: false,
      receivedAt: new Date(1_790_000_000_000),
    });
  });

  it("reads extended text, replies and the forwarded flag", async () => {
    const event = await normalizeWAMessage(
      dm({
        extendedTextMessage: {
          text: "see below",
          contextInfo: { isForwarded: true, stanzaId: "QUOTED1", participant: USER_PN },
        },
      }),
      ctx(),
    );
    expect(event?.text).toBe("see below");
    expect(event?.forwarded).toBe(true);
    expect(event?.replyToMessageId).toBe("QUOTED1");
  });

  it("takes image captions as text and references the media without downloading", async () => {
    const event = await normalizeWAMessage(
      dm({ imageMessage: { mimetype: "image/jpeg", caption: "school circular" } }),
      ctx(),
    );
    expect(event?.text).toBe("school circular");
    expect(event?.media).toEqual([
      {
        kind: "image",
        mimeType: "image/jpeg",
        handle: mediaHandle("MSG1"),
        caption: "school circular",
      },
    ]);
  });

  it("marks voice notes", async () => {
    const event = await normalizeWAMessage(
      dm({ audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: 4 } }),
      ctx(),
    );
    expect(event?.text).toBe("");
    expect(event?.media[0]).toMatchObject({ kind: "audio", voice: true, seconds: 4 });
  });

  it("passes on size, length, pages and file name for the limits (ADR-0014)", async () => {
    const pdf = await normalizeWAMessage(
      dm({
        documentMessage: {
          mimetype: "application/pdf",
          fileLength: 123_456,
          pageCount: 3,
          fileName: "term-dates.pdf",
        },
      }),
      ctx(),
    );
    expect(pdf?.media[0]).toMatchObject({ bytes: 123_456, pages: 3, fileName: "term-dates.pdf" });
  });

  it("unwraps disappearing-message wrappers and handles documents and stickers", async () => {
    const doc = await normalizeWAMessage(
      dm({
        ephemeralMessage: {
          message: { documentMessage: { mimetype: "application/pdf", caption: "term dates" } },
        },
      }),
      ctx(),
    );
    expect(doc?.media[0]).toMatchObject({ kind: "document", mimeType: "application/pdf" });
    expect(doc?.text).toBe("term dates");
    const sticker = await normalizeWAMessage(
      dm({ stickerMessage: { mimetype: "image/webp" } }),
      ctx(),
    );
    expect(sticker?.media[0]?.kind).toBe("sticker");
  });
});

describe("normalizeWAMessage: LID senders (Baileys v7)", () => {
  it("uses the PN that arrives alongside a LID (key.remoteJidAlt)", async () => {
    const event = await normalizeWAMessage(
      dm({ conversation: "hi" }, { remoteJid: USER_LID, remoteJidAlt: USER_PN }),
      ctx(),
    );
    expect(event).toMatchObject({ from: "+6581234567", fromKind: "phone" });
  });

  it("falls back to the LID lookup callback", async () => {
    const resolveLid = vi.fn(() => Promise.resolve("+918123456789"));
    const event = await normalizeWAMessage(
      dm({ conversation: "hi" }, { remoteJid: "900000000000002:5@lid" }),
      ctx({ resolveLid }),
    );
    expect(resolveLid).toHaveBeenCalledWith(USER_LID);
    expect(event).toMatchObject({ from: "+918123456789", fromKind: "phone" });
  });

  it("keeps an unresolvable LID and flags it so the gateway treats the sender as unknown", async () => {
    const event = await normalizeWAMessage(
      dm({ conversation: "hi" }, { remoteJid: USER_LID }),
      ctx(),
    );
    expect(event).toMatchObject({ from: USER_LID, fromKind: "lid" });
  });

  it("resolves group participants via participantAlt", async () => {
    const event = await normalizeWAMessage(
      inGroup({ conversation: "hi all" }, { participant: USER_LID, participantAlt: USER_PN }),
      ctx(),
    );
    expect(event).toMatchObject({ from: "+6581234567", groupId: GROUP });
  });
});

describe("normalizeWAMessage: groups (ADR-0002 §7)", () => {
  it("is addressed to Rift when Rift's LID is mentioned", async () => {
    const event = await normalizeWAMessage(
      inGroup({
        extendedTextMessage: {
          text: "@Rift what's on Friday?",
          contextInfo: { mentionedJid: [RIFT_LID] },
        },
      }),
      ctx(),
    );
    expect(event).toMatchObject({ groupId: GROUP, from: "+6581234567", addressedToRift: true });
  });

  it("is addressed to Rift when Rift's phone JID is mentioned in a caption", async () => {
    const event = await normalizeWAMessage(
      inGroup({
        imageMessage: {
          mimetype: "image/jpeg",
          caption: "@Rift add this",
          contextInfo: { mentionedJid: ["99912345678@s.whatsapp.net"] },
        },
      }),
      ctx(),
    );
    expect(event?.addressedToRift).toBe(true);
  });

  it("is not addressed to Rift when someone else is mentioned", async () => {
    const event = await normalizeWAMessage(
      inGroup({
        extendedTextMessage: {
          text: "@Ava ok",
          contextInfo: { mentionedJid: ["900000000000003@lid"] },
        },
      }),
      ctx(),
    );
    expect(event).not.toBeNull();
    expect(event?.addressedToRift).toBe(false);
  });

  it("is addressed to Rift when it quotes a Rift message", async () => {
    const event = await normalizeWAMessage(
      inGroup({
        extendedTextMessage: {
          text: "yes, that one",
          contextInfo: { stanzaId: "RIFTMSG", participant: RIFT_LID },
        },
      }),
      ctx(),
    );
    expect(event).toMatchObject({ addressedToRift: true, replyToMessageId: "RIFTMSG" });
  });
});

describe("normalizeWAMessage: ignored messages", () => {
  const ignored: [string, WAMessage][] = [
    ["own messages", dm({ conversation: "x" }, { fromMe: true })],
    ["status updates", dm({ conversation: "x" }, { remoteJid: "status@broadcast" })],
    ["newsletters", dm({ conversation: "x" }, { remoteJid: "120363000000000002@newsletter" })],
    ["reaction removals", dm({ reactionMessage: { text: "", key: { id: "MSG0" } } })],
    ["reactions that aren't one emoji", dm({ reactionMessage: { text: "hi", key: { id: "M0" } } })],
    ["group reactions", inGroup({ reactionMessage: { text: "👍", key: { id: "MSG0" } } })],
    ["other protocol messages", dm({ protocolMessage: { type: 3, key: { id: "MSG0" } } })],
    [
      "edits without text",
      dm({ protocolMessage: { type: 14, key: { id: "MSG0" }, editedMessage: {} } }),
    ],
    ["sender-key only", inGroup({ senderKeyDistributionMessage: { groupId: GROUP } })],
    ["empty content", dm({})],
    ["no content", { key: { remoteJid: USER_PN, id: "MSG1" } }],
    ["system stubs", { ...dm({ conversation: "x" }), messageStubType: 20 }],
  ];

  it.each(ignored)("skips %s", async (_name, msg) => {
    expect(await normalizeWAMessage(msg, ctx())).toBeNull();
  });
});

const decoded = (m: proto.IMessage): proto.IMessage =>
  proto.Message.decode(proto.Message.encode(m).finish());

// Real traffic is protobuf-decoded (decode-wa-message.js uses proto.Message.decode), not literals.
describe("normalizeWAMessage: protobuf-decoded content", () => {
  it("reads captions and mentions from a decoded image", async () => {
    const event = await normalizeWAMessage(
      inGroup(
        decoded({
          imageMessage: {
            mimetype: "image/jpeg",
            caption: "@Rift add this",
            contextInfo: { mentionedJid: [RIFT_LID], isForwarded: true },
          },
        }),
      ),
      ctx(),
    );
    expect(event).toMatchObject({ text: "@Rift add this", addressedToRift: true, forwarded: true });
  });

  it("reads decoded extended text with a quote of Rift", async () => {
    const event = await normalizeWAMessage(
      inGroup(
        decoded({
          extendedTextMessage: {
            text: "that one",
            contextInfo: { stanzaId: "RIFTMSG", participant: RIFT_PN },
          },
        }),
      ),
      ctx(),
    );
    expect(event).toMatchObject({ text: "that one", addressedToRift: true, forwarded: false });
  });

  it("reads a decoded voice note", async () => {
    const event = await normalizeWAMessage(
      dm(decoded({ audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } })),
      ctx(),
    );
    expect(event?.media).toEqual([
      {
        kind: "audio",
        mimeType: "audio/ogg; codecs=opus",
        handle: mediaHandle("MSG1"),
        voice: true,
      },
    ]);
  });
});

describe("normalizeWAMessage: shared locations, contacts and polls", () => {
  it("turns a location into a line the model can read", async () => {
    const event = await normalizeWAMessage(
      dm({
        locationMessage: {
          degreesLatitude: 1.28,
          degreesLongitude: 103.85,
          name: "Raffles Place",
          address: "Downtown Core",
        },
      }),
      ctx(),
    );
    expect(event?.text).toBe("[location: Raffles Place, Downtown Core (1.28000, 103.85000)]");
  });

  it("reads a contact card's name and numbers", async () => {
    const vcard =
      "BEGIN:VCARD\nVERSION:3.0\nFN:Maya Tan\nTEL;type=CELL;waid=6581234568:+65 8123 4568\nEND:VCARD";
    const event = await normalizeWAMessage(
      dm({ contactMessage: { displayName: "Maya Tan", vcard } }),
      ctx(),
    );
    expect(event?.text).toBe("[contact: Maya Tan, +65 8123 4568]");
  });

  it("reads a poll's question and options", async () => {
    const event = await normalizeWAMessage(
      dm({
        pollCreationMessageV3: {
          name: "Dinner?",
          options: [{ optionName: "Pasta" }, { optionName: "Rice" }],
        },
      }),
      ctx(),
    );
    expect(event?.text).toBe('[poll: "Dinner?" options: Pasta / Rice]');
  });
});

describe("normalizeWAMessage: view-once", () => {
  it("keeps neither the media nor the caption", async () => {
    const event = await normalizeWAMessage(
      dm({
        viewOnceMessageV2: {
          message: { imageMessage: { mimetype: "image/jpeg", caption: "my PIN", viewOnce: true } },
        },
      }),
      ctx(),
    );
    expect(event?.text).toBe("[view-once message, not opened]");
    expect(event?.media).toEqual([]);
  });
});

const REVOKE = proto.Message.ProtocolMessage.Type.REVOKE;
const MESSAGE_EDIT = proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;

/** A reaction as the sender's phone builds it, then cleaned by Baileys as on receive. */
const received = (reactedKey: proto.IMessageKey, text = "👍"): WAMessage => {
  const msg = dm({ reactionMessage: { text, key: reactedKey } }, { id: "REACT1" });
  cleanMessage(msg, RIFT_PN, RIFT_LID);
  return msg;
};

describe("normalizeWAMessage: reactions", () => {
  it("reaches Rift as [reacted …] on the reacted message when it reacts to Rift", async () => {
    // From the sender's side, Rift's message is not theirs and lives in their chat with Rift.
    const event = await normalizeWAMessage(
      received({ remoteJid: "99912345678@s.whatsapp.net", fromMe: false, id: "RIFTMSG" }),
      ctx(),
    );
    expect(event).toMatchObject({
      messageId: "REACT1",
      from: "+6581234567",
      addressedToRift: true,
      text: "[reacted 👍]",
      replyToMessageId: "RIFTMSG",
      reaction: { emoji: "👍" },
    });
  });

  it("also recognises Rift's message by its LID", async () => {
    const event = await normalizeWAMessage(
      received({ remoteJid: RIFT_LID, fromMe: false, id: "RIFTMSG" }),
      ctx(),
    );
    expect(event?.addressedToRift).toBe(true);
  });

  it("is stored but not addressed when someone reacts to their own message", async () => {
    const event = await normalizeWAMessage(
      received({ remoteJid: "99912345678@s.whatsapp.net", fromMe: true, id: "THEIRS" }),
      ctx(),
    );
    expect(event).toMatchObject({ addressedToRift: false, replyToMessageId: "THEIRS" });
  });

  it("accepts a heart without its variation selector as ❤️", async () => {
    const event = await normalizeWAMessage(
      received({ remoteJid: RIFT_LID, fromMe: false, id: "RIFTMSG" }, "\u2764"),
      ctx(),
    );
    expect(event?.reaction).toEqual({ emoji: "\u2764\uFE0F" });
  });
});

describe("normalizeWAMessage: edits and deletes", () => {
  it("reads an edit sent as a top-level protocol message", async () => {
    const event = await normalizeWAMessage(
      dm(
        {
          protocolMessage: {
            type: MESSAGE_EDIT,
            key: { id: "MSG0" },
            editedMessage: { conversation: "dinner at 8" },
          },
        },
        { id: "EDIT1" },
      ),
      ctx(),
    );
    expect(event).toMatchObject({
      messageId: "EDIT1",
      text: "dinner at 8",
      addressedToRift: true,
      revision: { kind: "edit", target: "MSG0" },
    });
    expect(event?.replyToMessageId).toBeUndefined();
  });

  it("reads an edit wrapped in editedMessage, and a caption edit (decoded protobuf)", async () => {
    const event = await normalizeWAMessage(
      inGroup(
        decoded({
          editedMessage: {
            message: {
              protocolMessage: {
                type: MESSAGE_EDIT,
                key: { id: "MSG0", participant: USER_PN },
                editedMessage: {
                  imageMessage: {
                    caption: "@Rift the new one",
                    contextInfo: { mentionedJid: [RIFT_PN] },
                  },
                },
              },
            },
          },
        }),
        { id: "EDIT2" },
      ),
      ctx(),
    );
    expect(event).toMatchObject({
      groupId: GROUP,
      text: "@Rift the new one",
      addressedToRift: true,
      revision: { kind: "edit", target: "MSG0" },
    });
  });

  it("does not address a group edit to Rift unless it mentions Rift", async () => {
    const event = await normalizeWAMessage(
      inGroup({
        protocolMessage: {
          type: MESSAGE_EDIT,
          key: { id: "MSG0" },
          editedMessage: { conversation: "8 instead" },
        },
      }),
      ctx(),
    );
    expect(event?.addressedToRift).toBe(false);
  });

  it("reads a delete for everyone, with no text", async () => {
    const msg = dm({ protocolMessage: { type: REVOKE, key: { id: "MSG0" } } }, { id: "DEL1" });
    expect(isRevoke(msg)).toBe(true);
    expect(isRevoke(dm({ conversation: "x" }))).toBe(false);
    const event = await normalizeWAMessage(msg, ctx());
    expect(event).toMatchObject({
      messageId: "DEL1",
      text: "",
      media: [],
      revision: { kind: "delete", target: "MSG0" },
    });
  });
});

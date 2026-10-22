import { EventEmitter } from "node:events";
import { proto, type WAMessage } from "baileys";
import { describe, expect, it, vi } from "vitest";
import { ownWaContent, READ_ONLY_MEMBERS, readOnlyView } from "./read-only.js";

/** A full socket: every send-like method is a spy that must never be called. */
function fullSocket() {
  const emitter = new EventEmitter();
  return {
    emitter,
    ev: {
      on: (e: string, l: (a: never) => void) =>
        void emitter.on(e, l as (...args: unknown[]) => void),
      emit: vi.fn(),
    },
    user: { id: "99900000001:4@s.whatsapp.net" },
    groupFetchAllParticipating: vi.fn(() => Promise.resolve({})),
    requestPairingCode: vi.fn(() => Promise.resolve("ABCD1234")),
    logout: vi.fn(() => Promise.resolve()),
    end: vi.fn(),
    sendMessage: vi.fn(),
    relayMessage: vi.fn(),
    readMessages: vi.fn(),
    sendReceipt: vi.fn(),
    sendReceipts: vi.fn(),
    sendPresenceUpdate: vi.fn(),
    groupLeave: vi.fn(),
    fetchMessageHistory: vi.fn(),
    sendPeerDataOperationMessage: vi.fn(),
  };
}

const SEND_LIKE = [
  "sendMessage",
  "relayMessage",
  "readMessages",
  "sendReceipt",
  "sendReceipts",
  "sendPresenceUpdate",
  "groupLeave",
  "fetchMessageHistory",
  "sendPeerDataOperationMessage",
] as const;

describe("read-only personal socket (ADR-0030 §2)", () => {
  it("has only the read-only members; no send, receipt, presence or history method", () => {
    const view = readOnlyView(fullSocket());
    expect(Object.keys(view).toSorted()).toEqual([...READ_ONLY_MEMBERS].toSorted());
    for (const name of [...SEND_LIKE, "ws"]) expect(name in view, name).toBe(false);
    expect(Object.keys(view.ev)).toEqual(["on"]);
    expect(Object.isFrozen(view)).toBe(true);
    // @ts-expect-error: a read-only socket has no sendMessage at all.
    expect(view.sendMessage).toBeUndefined();
    // @ts-expect-error: nor read receipts.
    expect(view.readMessages).toBeUndefined();
    // @ts-expect-error: nor presence (typing).
    expect(view.sendPresenceUpdate).toBeUndefined();
    // @ts-expect-error: nor emit, so no event can be faked into the session.
    expect(view.ev.emit).toBeUndefined();
  });

  it("forwards what it has and nothing else", async () => {
    const real = fullSocket();
    const view = readOnlyView(real);
    const seen = vi.fn();
    view.ev.on("connection.update", seen);
    real.emitter.emit("connection.update", { connection: "open" });
    expect(seen).toHaveBeenCalledWith({ connection: "open" });
    await view.groupFetchAllParticipating();
    await view.requestPairingCode("99900000001");
    await view.logout();
    view.end(undefined);
    expect(view.user?.id).toBe("99900000001:4@s.whatsapp.net");
    for (const name of SEND_LIKE) expect(real[name], name).not.toHaveBeenCalled();
    expect(real.ev.emit).not.toHaveBeenCalled();
  });
});

const GROUP = "120363000000000001@g.us";
const wa = (m: Partial<WAMessage>): WAMessage =>
  ({
    key: { remoteJid: GROUP, id: "M1", fromMe: false, participant: "900000000000009@lid" },
    messageTimestamp: 1_790_000_000,
    pushName: "Priya",
    ...m,
  }) as WAMessage;

describe("ownWaContent", () => {
  it("keeps text and captions with the sender's display name, never a number", () => {
    expect(ownWaContent(wa({ message: { conversation: "PE kit Friday" } }))).toEqual({
      kind: "text",
      jid: GROUP,
      id: "M1",
      text: "PE kit Friday",
      fromMe: false,
      sender: "Priya",
      at: new Date(1_790_000_000_000),
    });
    expect(
      ownWaContent(wa({ pushName: null, message: { imageMessage: { caption: "Timetable" } } })),
    ).toMatchObject({ text: "Timetable", sender: "Someone" });
    expect(
      ownWaContent(
        wa({ key: { remoteJid: GROUP, id: "M2", fromMe: true }, message: { conversation: "ok" } }),
      ),
    ).toMatchObject({ sender: "You", fromMe: true });
  });

  it("reads deletes and edits; ignores one-to-one chats and media without text", () => {
    const P = proto.Message.ProtocolMessage.Type;
    expect(
      ownWaContent(wa({ message: { protocolMessage: { type: P.REVOKE, key: { id: "M0" } } } })),
    ).toEqual({ kind: "delete", jid: GROUP, target: "M0" });
    expect(
      ownWaContent(
        wa({
          message: {
            protocolMessage: {
              type: P.MESSAGE_EDIT,
              key: { id: "M0" },
              editedMessage: { conversation: "Thursday, not Friday" },
            },
          },
        }),
      ),
    ).toEqual({ kind: "edit", jid: GROUP, target: "M0", text: "Thursday, not Friday" });
    expect(
      ownWaContent(
        wa({
          key: { remoteJid: "99900000002@s.whatsapp.net", id: "D1" },
          message: { conversation: "hi" },
        }),
      ),
    ).toBeNull();
    expect(ownWaContent(wa({ message: { imageMessage: {} } }))).toBeNull();
  });
});

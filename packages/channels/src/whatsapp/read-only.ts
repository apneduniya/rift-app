import makeWASocket, {
  type BaileysEventMap,
  type Contact,
  type GroupMetadata,
  isJidGroup,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  proto,
  toNumber,
  type WAMessage,
} from "baileys";
import { textOf } from "./normalize.js";
import type { SocketInit } from "./socket.js";

/**
 * A person's OWN WhatsApp, linked as a read-only device (ADR-0029 §2). This is everything the
 * gateway can do with such a socket: listen, see who it is, list groups, pair, unlink and close.
 * There is no way to send, react, mark read, show typing, leave a group or ask the phone for
 * history: those methods are not on this object, and the real socket is not reachable from it.
 * Read receipts and typing count as sending, because other people see them.
 */
export interface ReadOnlyWhatsAppSocket {
  readonly ev: {
    on<T extends keyof BaileysEventMap>(
      event: T,
      listener: (arg: BaileysEventMap[T]) => void,
    ): void;
  };
  readonly user: Contact | undefined;
  /** Every group the account is in (names and sizes are all the gateway keeps). */
  groupFetchAllParticipating(): Promise<{ [jid: string]: GroupMetadata }>;
  /** Pairing by code, for the person's own number only (the gateway checks the account after). */
  requestPairingCode(phoneNumber: string): Promise<string>;
  /** Unlinks this device from the account. Only for unlink. */
  logout(msg?: string): Promise<void>;
  end(error: Error | undefined): void;
}

/** The only members a read-only socket has. Tests check nothing else is reachable. */
export const READ_ONLY_MEMBERS = [
  "ev",
  "user",
  "groupFetchAllParticipating",
  "requestPairingCode",
  "logout",
  "end",
] as const satisfies readonly (keyof ReadOnlyWhatsAppSocket)[];

/** What a full socket must offer for `readOnlyView`; send methods may exist but are never copied. */
type FullSocket = Pick<
  ReadOnlyWhatsAppSocket,
  "ev" | "groupFetchAllParticipating" | "requestPairingCode" | "logout" | "end"
> & { readonly user: Contact | undefined };

/**
 * A new frozen object with only the read-only members, each calling the real socket. `ev` is a
 * fresh object whose only method is `on`, so `ev.emit` and the event buffer are not reachable
 * either. `user` is read live (Baileys sets it after pairing).
 */
export function readOnlyView(socket: FullSocket): ReadOnlyWhatsAppSocket {
  const ev = Object.freeze({
    on<T extends keyof BaileysEventMap>(event: T, listener: (arg: BaileysEventMap[T]) => void) {
      socket.ev.on(event, listener);
    },
  });
  const view: ReadOnlyWhatsAppSocket = {
    ev,
    get user() {
      return socket.user;
    },
    groupFetchAllParticipating: () => socket.groupFetchAllParticipating(),
    requestPairingCode: (phoneNumber: string) => socket.requestPairingCode(phoneNumber),
    logout: (msg?: string) => socket.logout(msg),
    end: (error: Error | undefined) => socket.end(error),
  };
  return Object.freeze(view);
}

export type ReadOnlySocketFactory = (init: SocketInit) => ReadOnlyWhatsAppSocket;

const HISTORY = proto.HistorySync.HistorySyncType;

/**
 * The real socket for a personal session, already behind `readOnlyView`. Never marked online (the
 * phone keeps its notifications), no link previews, never the full history. The phone's
 * `INITIAL_BOOTSTRAP` and `RECENT` history is processed, because Baileys needs it for LID
 * mappings and a relink uses it to fill the gap after each chat's cursor; the session drops
 * every message in it that isn't for a picked chat after its cursor, in memory.
 */
export const makeReadOnlyBaileysSocket: ReadOnlySocketFactory = ({ auth, logger, version }) =>
  readOnlyView(
    makeWASocket({
      auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, logger) },
      logger,
      ...(version ? { version } : {}),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: ({ syncType }) =>
        syncType === HISTORY.INITIAL_BOOTSTRAP || syncType === HISTORY.RECENT,
      generateHighQualityLinkPreview: false,
    }),
  );

/** What a group message means for the stored copy. */
export type OwnWaContent =
  | {
      kind: "text";
      jid: string;
      id: string;
      text: string;
      fromMe: boolean;
      sender: string;
      at: Date;
    }
  | { kind: "delete"; jid: string; target: string }
  | { kind: "edit"; jid: string; target: string; text: string };

const PROTOCOL = proto.Message.ProtocolMessage.Type;

/**
 * A group message as the personal session stores it: text (captions included; media is never
 * fetched), the sender's display name (never their number), or a delete or edit of an earlier
 * one. Null for anything else: one-to-one chats, status, reactions, polls votes, system stubs.
 */
export function ownWaContent(msg: WAMessage): OwnWaContent | null {
  const jid = msg.key.remoteJid;
  const id = msg.key.id;
  if (!jid || !id || isJidGroup(jid) !== true) return null;
  const content = normalizeMessageContent(msg.message);
  if (!content) return null;
  const p = content.protocolMessage;
  if (p) {
    const target = p.key?.id;
    if (!target) return null;
    if (p.type === PROTOCOL.REVOKE) return { kind: "delete", jid, target };
    if (p.type !== PROTOCOL.MESSAGE_EDIT) return null;
    const edited = normalizeMessageContent(p.editedMessage);
    const text = edited ? textOf(edited) : "";
    return text ? { kind: "edit", jid, target, text } : null;
  }
  const text = textOf(content);
  if (!text) return null;
  const ts = toNumber(msg.messageTimestamp);
  const fromMe = msg.key.fromMe === true;
  return {
    kind: "text",
    jid,
    id,
    text,
    fromMe,
    sender: fromMe ? "You" : (msg.pushName ?? "").trim() || "Someone",
    at: new Date(ts > 0 ? ts * 1000 : Date.now()),
  };
}

/** A message as the read-only socket delivers it (Baileys' type, so callers need not import it). */
export type ReadOnlyMessage = WAMessage;

import makeWASocket, {
  type AuthenticationState,
  type BaileysEventMap,
  type Contact,
  DisconnectReason,
  type GroupMetadata,
  makeCacheableSignalKeyStore,
  type WAMessage,
  type WAMessageKey,
  type WAVersion,
} from "baileys";

/**
 * The slice of a Baileys socket the adapter uses. Real sockets satisfy it structurally; tests pass
 * a fake. Keeping it small is what lets the adapter be tested without a network.
 */
export interface WhatsAppSocket {
  ev: {
    on<T extends keyof BaileysEventMap>(
      event: T,
      listener: (arg: BaileysEventMap[T]) => void,
    ): void;
  };
  readonly user: Contact | undefined;
  /** v7 LID↔PN mapping store; only knows pairs Baileys has already seen. */
  readonly signalRepository?: {
    lidMapping: { getPNForLID(lid: string): Promise<string | null> };
  };
  sendMessage(
    jid: string,
    content: { text: string } | { react: { text: string; key: WAMessageKey } },
    options?: { quoted?: WAMessage },
  ): Promise<WAMessage | undefined>;
  readMessages(keys: WAMessageKey[]): Promise<void>;
  groupMetadata(jid: string): Promise<GroupMetadata>;
  groupLeave(id: string): Promise<void>;
  /** "composing" shows typing… in that chat until Rift's message arrives (or it times out). */
  sendPresenceUpdate(type: "composing" | "paused", jid?: string): Promise<void>;
  requestPairingCode(phoneNumber: string): Promise<string>;
  /** Unlinks this device from the account (Linked devices). Only for unpairing. */
  logout(msg?: string): Promise<void>;
  end(error: Error | undefined): void;
}

/** Structural copy of Baileys' `ILogger` (not exported from the package root); pino satisfies it. */
export interface ILogger {
  level: string;
  child(obj: Record<string, unknown>): ILogger;
  trace(obj: unknown, msg?: string): void;
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export interface SocketInit {
  auth: AuthenticationState;
  logger: ILogger;
  version?: WAVersion;
}

export type SocketFactory = (init: SocketInit) => WhatsAppSocket;

/**
 * Real socket with Rift's ban-hygiene settings (ADR-0002 §3): never marked online (no presence
 * heartbeat; the phone keeps notifications), no history sync, no link-preview uploads.
 */
export const makeBaileysSocket: SocketFactory = ({ auth, logger, version }) =>
  makeWASocket({
    auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, logger) },
    logger,
    ...(version ? { version } : {}),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    generateHighQualityLinkPreview: false,
  });

/** pino-compatible logger that drops everything (default; Baileys is very chatty). */
export const silentLogger: ILogger = {
  level: "silent",
  child: () => silentLogger,
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Status code from `lastDisconnect.error` (a Boom in Baileys), read without importing Boom. */
export function disconnectCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("output" in error)) return undefined;
  const output: unknown = error.output;
  if (typeof output !== "object" || output === null || !("statusCode" in output)) return undefined;
  return typeof output.statusCode === "number" ? output.statusCode : undefined;
}

export type CloseAction = "logged_out" | "replaced" | "forbidden" | "restart" | "backoff";

/**
 * What to do after a close. Logged out: the device was unlinked, re-pair (runbook). Replaced:
 * another socket owns the number; reconnecting would fight the lease (ADR-0002 §2). Forbidden: the
 * number may be banned; a human looks first. Restart (515) is normal right after pairing.
 */
export function classifyClose(code: number | undefined): CloseAction {
  switch (code) {
    case DisconnectReason.loggedOut:
      return "logged_out";
    case DisconnectReason.connectionReplaced:
      return "replaced";
    case DisconnectReason.forbidden:
      return "forbidden";
    case DisconnectReason.restartRequired:
      return "restart";
    default:
      return "backoff";
  }
}

// Backoff is shared with the simulator adapter; re-exported for existing imports.
export { type BackoffOptions, backoffDelay, DEFAULT_BACKOFF } from "../backoff.js";

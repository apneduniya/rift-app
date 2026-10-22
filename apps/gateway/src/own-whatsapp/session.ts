import {
  type BackoffOptions,
  backoffDelay,
  classifyClose,
  createAuthState,
  DEFAULT_BACKOFF,
  disconnectCode,
  ownWaContent,
  type ReadOnlyMessage as WAMessage,
  type ReadOnlySocketFactory,
  type ReadOnlyWhatsAppSocket,
} from "@rift/channels";
import type { KeyProvider, SessionDataKey } from "@rift/crypto";
import {
  type Database,
  gwOwnWaChatsSync,
  gwOwnWaEdit,
  gwOwnWaEnded,
  gwOwnWaGapClosed,
  gwOwnWaIngest,
  gwOwnWaLinked,
  gwOwnWaPairing,
  gwOwnWaPicked,
  gwOwnWaResume,
  gwOwnWaRevoke,
  type OwnWaResume,
  type OwnWaSessionRow,
  withSystem,
} from "@rift/db";
import { scrubSecrets } from "../secrets.js";
import { quietBaileysLogger } from "../whatsapp/logging.js";
import { PgOwnAuthStore, sessionAuthKey } from "./auth-store.js";

/** How long a QR string or pairing code is shown in the portal. */
const QR_TTL_MS = 60_000;
const CODE_TTL_MS = 3 * 60_000;
/** Pairing stops after this long with nothing scanned (the database also ends it at 5 min). */
const PAIR_TIMEOUT_MS = 3 * 60_000;
const GROUP_SYNC_MS = 6 * 60 * 60_000;
const GROUP_SYNC_DEBOUNCE_MS = 5_000;
const MAX_TEXT = 4_000;

/**
 * The linked account's number as E.164 ("6581234567:12@s.whatsapp.net" → "+6581234567"). Only
 * compared, exactly, with Otie's own number here and (hashed) with the accounts already live in
 * the database, so it is not validated. Never logged.
 */
export function accountNumber(jid: string | undefined): string | null {
  const match = /^(\d{6,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid ?? "");
  return match?.[1] ? `+${match[1]}` : null;
}

export interface OwnWaSessionOptions {
  row: OwnWaSessionRow;
  db: Database;
  keys: KeyProvider;
  socketFactory: ReadOnlySocketFactory;
  log: (line: string) => void;
  /** Otie's own numbers (E.164): never linked as a parent's phone (`otie_number`). */
  otieNumbers?: readonly string[];
  /**
   * The session is over for good (unlinked, logged out, already linked elsewhere, Otie's number,
   * pairing timed out).
   */
  onEnded: () => void;
  now?: () => number;
  pairTimeoutMs?: number;
  backoff?: BackoffOptions;
}

/**
 * One WhatsApp a parent linked as a read-only device (ADR-0030; any phone they have in hand). It
 * pairs (QR or code, through the portal), refuses Otie's own number and an account already live
 * in Otie, lists the account's groups, and stores messages from the groups picked. That is all: it holds only a
 * `ReadOnlyWhatsAppSocket`, never touches the outbox, turns, `app.messages` or the household box.
 * Nothing it handles is logged beyond the session's short id and an event name.
 */
export class OwnWaSession {
  private socket: ReadOnlyWhatsAppSocket | undefined;
  private store: PgOwnAuthStore | undefined;
  /** The session's data key, unwrapped once at start and kept for the socket's life. */
  private authKey: SessionDataKey | undefined;
  private stopped = false;
  private linked = false;
  private codeRequested = false;
  private attempts = 0;
  private picked = new Set<string>();
  private resume = new Map<string, OwnWaResume>();
  private ready: Promise<void> | undefined;
  private markReady: (() => void) | undefined;
  /** Messages are stored one at a time, in arrival order, so cursors only move forward. */
  private queue: Promise<void> = Promise.resolve();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private groupTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;
  readonly id: string;

  constructor(private readonly opts: OwnWaSessionOptions) {
    this.now = opts.now ?? Date.now;
    this.id = opts.row.sessionId.slice(-8);
  }

  get sessionId(): string {
    return this.opts.row.sessionId;
  }

  get isLinked(): boolean {
    return this.linked;
  }

  /** Waits for every message handed to the session so far to be stored (tests, shutdown). */
  idle(): Promise<void> {
    return this.queue;
  }

  async start(): Promise<void> {
    if (this.opts.row.status === "pairing") {
      this.later(this.opts.pairTimeoutMs ?? PAIR_TIMEOUT_MS, () => {
        if (!this.linked && !this.stopped) void this.end("pair_expired");
      });
    }
    this.later(GROUP_SYNC_MS, () => this.scheduleGroupSync(), true);
    await this.connect();
  }

  /** `close` keeps the link (gateway restart, kill switch); `logout` unlinks the device too. */
  async stop(mode: "close" | "logout"): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.markReady?.();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    if (this.groupTimer) clearTimeout(this.groupTimer);
    this.authKey?.destroy();
    this.authKey = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    if (mode === "logout") await socket.logout().catch(() => undefined);
    socket.end(undefined);
    this.say(mode === "logout" ? "unlinked" : "closed");
  }

  /** The groups Otie may store from (the database refuses others anyway). */
  async refreshPicked(): Promise<void> {
    if (!this.linked || this.stopped) return;
    this.picked = await withSystem(this.opts.db, (tx) => gwOwnWaPicked(tx, this.sessionId));
  }

  private say(event: string): void {
    this.opts.log(`own whatsapp ${this.id}: ${event}`);
  }

  private later(ms: number, fn: () => void, repeat = false): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
      if (repeat && !this.stopped) this.later(ms, fn, true);
    }, ms);
    this.timers.add(t);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    if (!this.authKey) {
      // One unwrap (or, at the first start, one new key) per session start, not per reconnect.
      const key = await sessionAuthKey(this.opts.db, this.sessionId, this.opts.keys);
      if (!key) {
        this.say("gone");
        await this.stop("close");
        this.opts.onEnded();
        return;
      }
      if (this.stopped) return key.destroy();
      this.authKey = key;
    }
    this.store = new PgOwnAuthStore(this.opts.db, this.sessionId, this.opts.keys, this.authKey);
    const { state, saveCreds } = await createAuthState(this.store);
    const socket = this.opts.socketFactory({
      auth: state,
      logger: quietBaileysLogger((line) => this.say(`baileys: ${line}`)),
    });
    this.socket = socket;
    // Jobs still waiting on the previous connection go on (and drop, if it never linked).
    this.markReady?.();
    this.ready = new Promise((resolve) => (this.markReady = resolve));
    socket.ev.on("creds.update", () => {
      if (!this.stopped) void saveCreds().catch(() => this.say("creds not saved"));
    });
    socket.ev.on("connection.update", (u) => {
      if (socket !== this.socket) return;
      void this.onConnection(socket, u).catch((e: unknown) => {
        this.say(`connection handling failed (${e instanceof Error ? e.name : "error"})`);
        // Never leave queued messages waiting on an open that failed half-way.
        this.markReady?.();
      });
    });
    socket.ev.on("messages.upsert", ({ messages }) => {
      if (socket === this.socket) this.enqueue(() => this.onMessages(messages));
    });
    socket.ev.on("messaging-history.set", ({ messages }) => {
      if (socket === this.socket) this.enqueue(() => this.onHistory(messages));
    });
    socket.ev.on("groups.upsert", () => this.scheduleGroupSync());
    socket.ev.on("groups.update", () => this.scheduleGroupSync());
  }

  private enqueue(job: () => Promise<void>): void {
    this.queue = this.queue
      .then(job)
      .catch((e: unknown) => this.say(`store failed (${e instanceof Error ? e.name : "error"})`));
  }

  private async onConnection(
    socket: ReadOnlyWhatsAppSocket,
    u: { connection?: string; qr?: string; lastDisconnect?: { error?: unknown } },
  ): Promise<void> {
    if (u.qr && !this.linked) await this.onQr(socket, u.qr);
    if (u.connection === "open") await this.onOpen(socket);
    if (u.connection === "close") await this.onClose(disconnectCode(u.lastDisconnect?.error));
  }

  private async onQr(socket: ReadOnlyWhatsAppSocket, qr: string): Promise<void> {
    const { row, db } = this.opts;
    if (row.method === "qr") {
      await withSystem(db, (tx) =>
        gwOwnWaPairing(tx, this.sessionId, {
          qr,
          code: null,
          expiresAt: new Date(this.now() + QR_TTL_MS),
        }),
      );
      return;
    }
    if (this.codeRequested || !row.pairingNumber) return;
    this.codeRequested = true;
    // Pairing by code goes to the number the parent typed (cleared once linked; never logged).
    const code = await socket.requestPairingCode(row.pairingNumber.replace(/\D/g, ""));
    await withSystem(db, (tx) =>
      gwOwnWaPairing(tx, this.sessionId, {
        qr: null,
        code,
        expiresAt: new Date(this.now() + CODE_TTL_MS),
      }),
    );
  }

  private async onOpen(socket: ReadOnlyWhatsAppSocket): Promise<void> {
    const number = accountNumber(socket.user?.id);
    if (!number) {
      this.markReady?.();
      return;
    }
    if (this.opts.otieNumbers?.includes(number)) {
      // Otie's own number is never a parent's phone: end the link, log this device out.
      this.say("refused: Otie's own number");
      this.markReady?.();
      await withSystem(this.opts.db, (tx) => gwOwnWaEnded(tx, this.sessionId, "otie_number")).catch(
        () => undefined,
      );
      await this.stop("logout");
      this.opts.onEnded();
      return;
    }
    const result = await withSystem(this.opts.db, (tx) =>
      gwOwnWaLinked(tx, this.sessionId, number),
    );
    if (result !== "linked") {
      // Already linked and live in Otie, or unlinked meanwhile: log this device out and stop.
      this.say(result === "already_linked" ? "refused: already linked in Otie" : "gone");
      this.markReady?.();
      await this.stop("logout");
      this.opts.onEnded();
      return;
    }
    if (!this.linked) this.say("linked");
    this.linked = true;
    this.attempts = 0;
    await this.refreshPicked();
    const resume = await withSystem(this.opts.db, (tx) => gwOwnWaResume(tx, this.sessionId));
    this.resume = new Map(resume.map((r) => [r.jid, r]));
    this.markReady?.();
    this.scheduleGroupSync(0);
  }

  private async onClose(code: number | undefined): Promise<void> {
    if (this.stopped) return;
    const action = classifyClose(code);
    if (action === "logged_out" || action === "forbidden") {
      // 401: the person removed the device on their phone. 403: WhatsApp refused the account.
      // Either way the session is dead: same as an unlink (keys wiped, messages kept).
      await this.end(action === "logged_out" ? "logged_out" : "forbidden");
      return;
    }
    if (action === "replaced") {
      this.say("replaced by another connection; stopping");
      await this.stop("close");
      this.opts.onEnded();
      return;
    }
    if (this.store?.gone) {
      await this.stop("close");
      this.opts.onEnded();
      return;
    }
    const delay =
      action === "restart"
        ? 0
        : backoffDelay(this.attempts++, this.opts.backoff ?? DEFAULT_BACKOFF);
    this.socket = undefined;
    this.later(delay, () => {
      void this.connect().catch(() => this.say("reconnect failed"));
    });
  }

  private async end(reason: "logged_out" | "forbidden" | "pair_expired"): Promise<void> {
    this.say(`ended (${reason})`);
    await withSystem(this.opts.db, (tx) => gwOwnWaEnded(tx, this.sessionId, reason)).catch(
      () => undefined,
    );
    await this.stop("close");
    this.opts.onEnded();
  }

  private scheduleGroupSync(delay = GROUP_SYNC_DEBOUNCE_MS): void {
    if (this.stopped || !this.linked) return;
    if (this.groupTimer) clearTimeout(this.groupTimer);
    this.groupTimer = setTimeout(() => {
      this.groupTimer = undefined;
      void this.syncGroups().catch(() => this.say("group list failed"));
    }, delay);
  }

  /** The account's groups: names and sizes only, never participants. */
  async syncGroups(): Promise<void> {
    const socket = this.socket;
    if (!socket || !this.linked) return;
    const groups = await socket.groupFetchAllParticipating();
    // A community's parent group carries no messages of its own; its sub-groups are listed.
    const chats = Object.values(groups)
      .filter((g) => !g.isCommunity)
      .map((g) => ({
        jid: g.id,
        name: g.subject ?? "",
        size: g.participants?.length ?? g.size ?? null,
      }));
    await withSystem(this.opts.db, (tx) => gwOwnWaChatsSync(tx, this.sessionId, chats));
  }

  /** Live messages: only picked groups are stored; everything else is dropped here, in memory. */
  private async onMessages(messages: readonly WAMessage[]): Promise<void> {
    // The offline backlog arrives right after `open`: wait until the link is confirmed and the
    // picked groups are loaded, or it would be dropped.
    await this.ready;
    if (!this.linked || this.stopped) return;
    for (const m of messages) await this.handle(m);
  }

  /**
   * A relink's history sync: for each resumed chat, only messages after its cursor are stored. If
   * the history reaches back to the cursor, nothing is missing and the chat's gap is closed.
   */
  private async onHistory(messages: readonly WAMessage[]): Promise<void> {
    await this.ready;
    if (!this.linked || this.resume.size === 0) return;
    const reached = new Set<string>();
    for (const m of messages) {
      const jid = m.key.remoteJid;
      const from = jid ? this.resume.get(jid) : undefined;
      if (!jid || !from || !this.picked.has(jid)) continue;
      const at = Number(m.messageTimestamp ?? 0) * 1000;
      if (m.key.id === from.cursorId || (at > 0 && at <= from.cursorAt.getTime())) {
        reached.add(jid);
        continue;
      }
      await this.handle(m);
    }
    for (const jid of reached) {
      await withSystem(this.opts.db, (tx) => gwOwnWaGapClosed(tx, this.sessionId, jid));
    }
  }

  private async handle(m: WAMessage): Promise<void> {
    const c = ownWaContent(m);
    if (!c || !this.picked.has(c.jid)) return;
    const { db } = this.opts;
    if (c.kind === "delete") {
      await withSystem(db, (tx) => gwOwnWaRevoke(tx, this.sessionId, c.jid, c.target));
      return;
    }
    // Pasted secrets (codes, cards, ID numbers) never reach storage (ADR-0017).
    const text = scrubSecrets(c.text).text.slice(0, MAX_TEXT);
    if (c.kind === "edit") {
      await withSystem(db, (tx) => gwOwnWaEdit(tx, this.sessionId, c.jid, c.target, text));
      return;
    }
    await withSystem(db, (tx) =>
      gwOwnWaIngest(tx, this.sessionId, {
        jid: c.jid,
        waId: c.id,
        sender: c.sender,
        fromMe: c.fromMe,
        text,
        sentAt: c.at,
      }),
    );
  }
}

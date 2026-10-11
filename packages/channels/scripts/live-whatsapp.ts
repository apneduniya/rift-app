/**
 * Live test harness for the WhatsApp adapter (dev only, never deployed).
 *
 *   RIFT_TEST_NUMBER=+65XXXXXXXX pnpm --filter @rift/channels live
 *
 * Pairs a test number by pairing code, then answers messages so the channel layer can be checked
 * end to end on real phones. Auth state is kept in `.wa-dev/` (gitignored). Stop with Ctrl-C:
 * the socket is closed with `end`, never `logout`, so the pairing survives restarts.
 * Run with `--reset` to forget the pairing.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BaileysAdapter,
  type Choice,
  createAuthState,
  type InboundEvent,
  type KeyValueStore,
  mayMessage,
  OutboundPacer,
  parseChoiceReply,
  ReplyFirstViolation,
  type SendTarget,
  toE164,
} from "../src/index.js";

const DIR = join(process.cwd(), ".wa-dev");
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const mask = (id: string) => (id.length > 4 ? `…${id.slice(-4)}` : id);

/** One JSON file, 0600. Fine for a dev harness; the gateway stores this encrypted in Postgres. */
class FileKeyValueStore implements KeyValueStore {
  private data: Record<string, string> = {};
  private constructor(private readonly file: string) {}

  static async open(file: string): Promise<FileKeyValueStore> {
    const store = new FileKeyValueStore(file);
    try {
      store.data = JSON.parse(await readFile(file, "utf8")) as Record<string, string>;
    } catch {
      store.data = {};
    }
    return store;
  }

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.data[key] ?? null);
  }

  async set(entries: Readonly<Record<string, string>>): Promise<void> {
    Object.assign(this.data, entries);
    await this.flush();
  }

  async delete(keys: readonly string[]): Promise<void> {
    for (const k of keys) delete this.data[k];
    await this.flush();
  }

  private flush(): Promise<void> {
    return writeFile(this.file, JSON.stringify(this.data), { mode: 0o600 });
  }
}

const MENU: Choice[] = [
  { id: "swim", label: "Ava swim Fri 4pm" },
  { id: "chess", label: "Leo chess Tue 5pm" },
  { id: "bins", label: "Bin day Thu" },
];

async function main(): Promise<void> {
  if (process.argv.includes("--reset")) {
    await rm(DIR, { recursive: true, force: true });
    say("Pairing forgotten (.wa-dev removed).");
    return;
  }
  await mkdir(DIR, { recursive: true, mode: 0o700 });
  const authState = await createAuthState(await FileKeyValueStore.open(join(DIR, "auth.json")));

  // Reply-first for the harness: only identities that wrote to us this run, or earlier runs.
  const messagedUs = new Set<string>();
  const pendingMenu = new Set<string>();
  const canMessage = async (t: SendTarget) =>
    mayMessage({ hasMessagedRift: messagedUs.has(t.groupId ?? t.to), optedOut: false });

  const adapter = new BaileysAdapter({
    shard: 0,
    authState,
    canMessage,
    pacer: new OutboundPacer({ perMinute: 20, burst: 3, jitterMs: [400, 1200] }),
    onConnectionState: (s) => say(`[state] ${JSON.stringify(s)}`),
  });

  const reply = async (
    to: string,
    text: string,
    ev: InboundEvent,
    choices?: Choice[],
    multi = false,
  ) => {
    const target: SendTarget = ev.groupId
      ? { channel: "whatsapp", shard: 0, to, groupId: ev.groupId }
      : { channel: "whatsapp", shard: 0, to };
    const message = choices ? { text, choices, multiSelect: multi } : { text };
    const { messageId } = await adapter.send(target, message, `${ev.messageId}:reply`);
    say(`[sent] ${mask(messageId)} → ${mask(to)}`);
  };

  await adapter.start(async (ev) => {
    const who = ev.groupId ?? ev.from;
    messagedUs.add(who);
    say(
      `[inbound] from=${mask(ev.from)} kind=${ev.fromKind ?? "phone"} group=${ev.groupId ? mask(ev.groupId) : "-"} ` +
        `addressed=${ev.addressedToRift} forwarded=${ev.forwarded} media=${ev.media.map((m) => (m.voice ? "voice" : m.kind)).join(",") || "-"} ` +
        `reply=${ev.replyToMessageId ? "yes" : "no"} text=${JSON.stringify(ev.text.slice(0, 80))}`,
    );
    if (ev.groupId && !ev.addressedToRift)
      return say("  (group message not addressed to Rift: no reply)");

    const text = ev.text.trim().toLowerCase();
    if (pendingMenu.has(who)) {
      const picked = parseChoiceReply(ev.text, MENU, true);
      if (picked) {
        pendingMenu.delete(who);
        const labels = MENU.filter((c) => picked.includes(c.id)).map((c) => c.label);
        return reply(
          ev.from,
          picked.length ? `Saved: ${labels.join("; ")}.` : "Okay, nothing saved.",
          ev,
        );
      }
    }
    if (text === "menu") {
      pendingMenu.add(who);
      return reply(ev.from, "From your calendar I found 3 things. Keep which?", ev, MENU, true);
    }
    if (text === "probe") {
      try {
        await adapter.send(
          { channel: "whatsapp", shard: 0, to: "+99900000001" },
          { text: "should never send" },
          `${ev.messageId}:probe`,
        );
        return reply(ev.from, "PROBLEM: a message to a stranger was allowed.", ev);
      } catch (error) {
        const ok = error instanceof ReplyFirstViolation;
        return reply(
          ev.from,
          ok
            ? "Reply-first works: messaging someone who never wrote to Rift was blocked."
            : `Unexpected error: ${String(error)}`,
          ev,
        );
      }
    }
    if (ev.media.length > 0) {
      const sizes = await Promise.all(
        ev.media.map((m) =>
          adapter.downloadMedia(m.handle).then(
            (b) => `${m.voice ? "voice note" : m.kind} ${b.length} bytes`,
            () => `${m.kind} (download failed)`,
          ),
        ),
      );
      return reply(
        ev.from,
        `Got it: ${sizes.join(", ")}${ev.text ? ` — caption "${ev.text}"` : ""}.`,
        ev,
      );
    }
    return reply(
      ev.from,
      `I read: "${ev.text}"${ev.forwarded ? " (forwarded)" : ""}${ev.replyToMessageId ? " (a reply)" : ""}. Try: menu · probe · send a voice note or photo.`,
      ev,
    );
  });

  const number = process.env["RIFT_TEST_NUMBER"];
  if (!authState.state.creds.registered) {
    if (!number || !toE164(number)) {
      say(
        "Not paired yet. Set RIFT_TEST_NUMBER=+<country><number> (the WhatsApp number to link) and run again.",
      );
    } else {
      const code = await adapter.requestPairingCode(toE164(number) ?? number);
      say(
        `\nPairing code: ${code}\nOn the phone with that number: WhatsApp → Settings → Linked devices → Link a device → "Link with phone number instead" → enter the code.\n`,
      );
    }
  } else {
    say("Already paired; waiting for messages. Ctrl-C to stop.");
  }

  const shutdown = () => {
    adapter.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
});

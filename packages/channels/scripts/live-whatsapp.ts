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
  createAuthState,
  DemoBot,
  type KeyValueStore,
  OutboundPacer,
  toE164,
} from "../src/index.js";

const DIR = join(process.cwd(), ".wa-dev");
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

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

async function main(): Promise<void> {
  if (process.argv.includes("--reset")) {
    await rm(DIR, { recursive: true, force: true });
    say("Pairing forgotten (.wa-dev removed).");
    return;
  }
  await mkdir(DIR, { recursive: true, mode: 0o700 });
  const authState = await createAuthState(await FileKeyValueStore.open(join(DIR, "auth.json")));

  // Reply-first for the harness: only identities that wrote to us during this run.
  const bot = new DemoBot({ shard: 0, probeTo: "+99900000001", log: say });
  const adapter = new BaileysAdapter({
    shard: 0,
    authState,
    canMessage: bot.canMessage,
    pacer: new OutboundPacer({ perMinute: 20, burst: 3, jitterMs: [400, 1200] }),
    onConnectionState: (s) => say(`[state] ${JSON.stringify(s)}`),
  });
  await adapter.start(bot.handlerFor(adapter));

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

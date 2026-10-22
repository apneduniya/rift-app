/**
 * Memory floor of an idle Baileys socket, for the personal read-only sessions (ADR-0030 cost).
 * Dev only, never deployed, and it never talks to WhatsApp:
 *
 *   pnpm --filter @rift/channels measure-memory            # 50 sockets
 *   pnpm --filter @rift/channels measure-memory -- 200
 *
 * It starts a local WebSocket server that accepts the upgrade and then stays silent, opens N
 * sockets with fresh creds against it (the same options the gateway uses), waits until each is
 * waiting for the server's handshake, and reports the RSS and heap growth per socket after a GC.
 * That is a floor: a paired, live session also holds Signal sessions, sender keys for each group,
 * the LID mapping cache and the message retry cache, which this cannot create without a real
 * account (see ADR-0030 for the estimate on top).
 */
import { createServer } from "node:http";
import makeWASocket, { initAuthCreds, makeCacheableSignalKeyStore } from "baileys";
import { WebSocketServer } from "ws";
import { silentLogger } from "../src/whatsapp/socket.js";

const n = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 50);
const say = (line: string) => process.stdout.write(`${line}\n`);
const gc = (globalThis as { gc?: () => void }).gc;
const settle = () => new Promise((r) => setTimeout(r, 1500));
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(2);

const http = createServer();
const wss = new WebSocketServer({ server: http });
const held: unknown[] = [];
wss.on("connection", (ws) => held.push(ws)); // accept, then say nothing
await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
const address = http.address();
if (!address || typeof address === "string") throw new Error("no port");
const url = new URL(`ws://127.0.0.1:${address.port}/ws/chat`);

const memKeys = () => new Map<string, string>();
const sample = async () => {
  gc?.();
  await settle();
  gc?.();
  const m = process.memoryUsage();
  return { rss: m.rss, heap: m.heapUsed, external: m.external + m.arrayBuffers };
};

const before = await sample();
const sockets: { end(e: Error | undefined): void }[] = [];
for (let i = 0; i < n; i++) {
  const store = memKeys();
  const keys = {
    get: (_type: string, ids: string[]) =>
      Promise.resolve(Object.fromEntries(ids.flatMap((id) => (store.has(id) ? [[id, {}]] : [])))),
    set: () => Promise.resolve(),
  };
  sockets.push(
    makeWASocket({
      auth: {
        creds: initAuthCreds(),
        // Baileys boundary: the key store shape is enough for an unpaired socket.
        keys: makeCacheableSignalKeyStore(keys as never, silentLogger),
      },
      logger: silentLogger,
      waWebSocketUrl: url,
      connectTimeoutMs: 600_000,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      generateHighQualityLinkPreview: false,
    }),
  );
}
await settle();
const after = await sample();
say(
  `Sockets: ${n} (server connections held: ${held.length})${gc ? "" : " — run with --expose-gc"}`,
);
say(
  `RSS growth: ${mb(after.rss - before.rss)} MB total, ${mb((after.rss - before.rss) / n)} MB per socket`,
);
say(
  `Heap growth: ${mb(after.heap - before.heap)} MB total, ${mb((after.heap - before.heap) / n)} MB per socket`,
);
say(`External + ArrayBuffers: ${mb((after.external - before.external) / n)} MB per socket`);
for (const s of sockets) s.end(undefined);
wss.close();
http.close();
process.exit(0);

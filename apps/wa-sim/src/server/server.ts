import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { BotHub } from "./bot-hub.js";
import { type Logger, silentLogger } from "./log.js";
import { handleMediaGet, handleMediaUpload } from "./media.js";
import { EMPTY, seed } from "./seed.js";
import { SimState } from "./state.js";
import { serveStatic } from "./static.js";
import { SimStore } from "./store.js";
import { UiHub } from "./ui-hub.js";

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

export const DEFAULT_BOT_TOKEN = "rift-sim-dev-token";
export const DEFAULT_RIFT_PHONE = "+99900000000";

export interface SimServerOptions {
  port?: number;
  host?: string;
  /** Null keeps everything in memory (tests). */
  dataDir?: string | null;
  reset?: boolean;
  botToken?: string;
  riftPhone?: string;
  /** Built UI to serve; omitted in tests. */
  uiDir?: string;
  /**
   * Dev hook: gets the HTTP server before it listens (Vite HMR attaches to it) and returns
   * Connect-style middleware (Vite) for everything that isn't API, media or the sockets.
   */
  devMiddleware?: (server: Server) => Promise<Middleware>;
  log?: Logger;
}

export interface SimServer {
  readonly url: string;
  readonly port: number;
  readonly state: SimState;
  readonly bots: BotHub;
  close(): Promise<void>;
}

export async function createSimServer(opts: SimServerOptions = {}): Promise<SimServer> {
  const log = opts.log ?? silentLogger;
  const store = new SimStore(opts.dataDir ?? null);
  if (opts.reset) await store.reset();
  const loaded = await store.load();
  const state = new SimState(
    loaded ?? structuredClone(EMPTY),
    opts.riftPhone ?? DEFAULT_RIFT_PHONE,
  );
  if (!loaded) seed(state);
  state.on(() => store.schedule(() => state.toJSON()));
  store.schedule(() => state.toJSON());

  const ui = new UiHub(state);
  const bots = new BotHub({
    state,
    store,
    token: opts.botToken ?? DEFAULT_BOT_TOKEN,
    log,
    onTyping: (chatId, personId, s) => ui.typing(chatId, personId, s),
  });

  let middleware: Middleware | undefined;
  const http = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://sim");
    const done = (error?: unknown) => {
      if (error) log(`http: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) {
        res.writeHead(error ? 500 : 404, { "content-type": "text/plain" });
        res.end(error ? "error" : "not found");
      }
    };
    if (req.method === "POST" && url.pathname === "/api/media") {
      handleMediaUpload(req, res, url, state, store).catch(done);
    } else if (req.method === "GET" && url.pathname.startsWith("/media/")) {
      handleMediaGet(res, url.pathname.slice("/media/".length), state, store).catch(done);
    } else if (url.pathname === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, bot: bots.connected }));
    } else if (middleware) {
      middleware(req, res, () => done());
    } else if (opts.uiDir) {
      serveStatic(opts.uiDir, url.pathname, res).catch(done);
    } else {
      done();
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  http.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://sim").pathname;
    if (path !== "/ui" && path !== "/bot") {
      if (!opts.devMiddleware) socket.destroy(); // in dev, Vite's HMR socket handles its own path
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (path === "/bot") bots.accept(ws);
      else ui.accept(ws);
    });
  });

  if (opts.devMiddleware) middleware = await opts.devMiddleware(http);
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve);
  });
  const { port } = http.address() as AddressInfo;
  const host = opts.host && opts.host !== "0.0.0.0" ? opts.host : "localhost";

  return {
    url: `http://${host === "127.0.0.1" ? "localhost" : host}:${port}`,
    port,
    state,
    bots,
    async close() {
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await store.flush();
    },
  };
}

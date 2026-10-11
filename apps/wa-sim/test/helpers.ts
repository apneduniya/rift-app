import { WebSocket } from "ws";
import type { UiCommand } from "../src/shared/ui-protocol.js";
import { createSimServer, type SimServer } from "../src/server/server.js";

export const TOKEN = "test-token";

/** In-memory simulator on a random port. */
export function startSim(): Promise<SimServer> {
  return createSimServer({ port: 0, dataDir: null, botToken: TOKEN });
}

/** A raw WebSocket client that buffers JSON frames and lets tests wait for one. */
export class JsonClient<E extends { type: string } = { type: string }> {
  readonly frames: E[] = [];
  closed: { code: number } | undefined;
  private waiters: (() => void)[] = [];

  private constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      this.frames.push(JSON.parse(String(raw)) as E);
      this.wake();
    });
    ws.on("close", (code) => {
      this.closed = { code };
      this.wake();
    });
  }

  static async open<E extends { type: string }>(url: string): Promise<JsonClient<E>> {
    const ws = new WebSocket(url);
    const client = new JsonClient<E>(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return client;
  }

  send(frame: object): void {
    this.ws.send(JSON.stringify(frame));
  }

  /** Waits for (and consumes) the first buffered frame matching `match`. */
  async next<T extends E>(match: (f: E) => f is T, timeoutMs?: number): Promise<T>;
  async next(match: (f: E) => boolean, timeoutMs?: number): Promise<E>;
  async next(match: (f: E) => boolean, timeoutMs = 3_000): Promise<E> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const i = this.frames.findIndex(match);
      if (i >= 0) return this.frames.splice(i, 1)[0] as E;
      if (Date.now() > deadline) throw new Error("timed out waiting for a frame");
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async waitClosed(timeoutMs = 3_000): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!this.closed) throw new Error("socket did not close");
    return this.closed.code;
  }

  close(): void {
    this.ws.close();
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }
}

/** A browser tab acting as one fake person. */
export async function personTab(sim: SimServer, personId: string): Promise<JsonClient> {
  const tab = await JsonClient.open(`ws://localhost:${sim.port}/ui`);
  await tab.next((f) => f.type === "snapshot");
  const cmd: UiCommand = { type: "act", personId };
  tab.send(cmd);
  return tab;
}

export function say(tab: JsonClient, cmd: UiCommand): void {
  tab.send(cmd);
}

export const personId = (sim: SimServer, name: string): string => {
  const p = sim.state.listPeople().find((x) => x.name === name);
  if (!p) throw new Error(`no ${name}`);
  return p.id;
};

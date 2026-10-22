import type { ChannelAdapter } from "@rift/channels";
import { afterEach, describe, expect, it } from "vitest";
import { GatewayStats, healthSnapshot, startHealthServer } from "./health.js";
import { quietBaileysLogger } from "./whatsapp/logging.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()));
});

const sim = (connected: boolean): ChannelAdapter => ({
  kind: "whatsapp",
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  send: () => Promise.resolve({ messageId: "x" }),
  isConnected: () => connected,
});

describe("/health", () => {
  it("counts Baileys problems from the quiet logger, and nothing else", () => {
    const stats = new GatewayStats();
    const logger = quietBaileysLogger(
      () => undefined,
      (p) => stats.problem(p),
    );
    logger.error({ err: new Error("Bad MAC") }, "failed to decrypt message");
    logger.error({ err: new Error("Bad MAC") }, "failed to decrypt message");
    logger.error({ error: new Error("Connection Closed") }, "transaction failed, rolling back");
    logger.warn({}, "Failed to create own LID session");
    logger.warn({}, "something else");
    expect(stats).toMatchObject({ decryptFailures: 2, transactionFailures: 1, reconnects: 0 });
  });

  it("serves counts and states only, on 127.0.0.1, and 404 for anything else", async () => {
    const at = new Date("2026-10-17T08:00:00Z");
    const stats = new GatewayStats(() => at);
    stats.inbound();
    stats.reconnect();
    const server = await startHealthServer({
      port: 0,
      snapshot: () => healthSnapshot("sim", sim(true), stats, 3),
      log: () => undefined,
    });
    expect(server).not.toBeNull();
    if (!server) return;
    closers.push(server.close);

    const res = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      driver: "sim",
      connected: true,
      paired: null,
      leaseHeld: null,
      halted: null,
      lastInboundAt: "2026-10-17T08:00:00.000Z",
      lastOutboundAt: null,
      reconnects: 1,
      decryptFailures: 0,
      transactionFailures: 0,
      sentToday: 3,
      ownWhatsApp: null,
    });
    expect((await fetch(`http://127.0.0.1:${server.port}/`)).status).toBe(404);
  });

  it("reports linked phones' sessions as two numbers, nothing else", async () => {
    // Shaped like `OwnWaManager.counts()`; extra fields never reach the body.
    const ownWa = {
      counts: () => ({ sessions: 7, linked: 5, sessionIds: ["fictional-session-id"] }),
    };
    const server = await startHealthServer({
      port: 0,
      snapshot: () => healthSnapshot("baileys", sim(true), new GatewayStats(), 0, ownWa),
      log: () => undefined,
    });
    if (!server) throw new Error("no server");
    closers.push(server.close);
    const body = (await (await fetch(`http://127.0.0.1:${server.port}/health`)).json()) as Record<
      string,
      unknown
    >;
    expect(body["ownWhatsApp"]).toEqual({ sessions: 7, linked: 5 });
    expect(JSON.stringify(body)).not.toContain("fictional-session-id");
  });

  it("logs and carries on when the port is taken", async () => {
    const first = await startHealthServer({
      port: 0,
      snapshot: () => healthSnapshot("sim", sim(false), new GatewayStats(), 0),
      log: () => undefined,
    });
    if (!first) throw new Error("no server");
    closers.push(first.close);
    const log: string[] = [];
    const second = await startHealthServer({
      port: first.port,
      snapshot: () => healthSnapshot("sim", sim(false), new GatewayStats(), 0),
      log: (l) => log.push(l),
    });
    expect(second).toBeNull();
    expect(log[0]).toMatch(/health: not listening on 127\.0\.0\.1:\d+ \(EADDRINUSE\)/);
  });
});

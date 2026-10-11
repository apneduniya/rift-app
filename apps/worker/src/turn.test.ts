import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, schema, withSystem, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { verifyTurnToken } from "@rift/tools";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { TURN_QUEUE, turnQueueOptions } from "./queues.js";
import { callBox, configureWorker, conversationTurn } from "./turn.js";

const KEY = "test-only-turn-token-key-0123456789";
const BOX_TOKEN = "test-only-box-agent-token-0123";
const { db, pool } = createDatabase(inject("appUrl"));
const received: Array<Record<string, unknown>> = [];

/** A fake box agent: records the request and streams a successful turn. */
const box = createServer((req: IncomingMessage, res) => {
  let body = "";
  req.on("data", (c: Buffer) => (body += c.toString()));
  req.on("end", () => {
    if (req.headers.authorization !== `Bearer ${BOX_TOKEN}`) return void res.writeHead(401).end();
    const r = JSON.parse(body) as Record<string, unknown>;
    received.push(r);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(
      `${JSON.stringify({ type: "session_init", turnId: r["turnId"], sessionId: "sess-1" })}\n`,
    );
    res.write(
      `${JSON.stringify({ type: "tool_call", turnId: r["turnId"], id: "t1", name: "mcp__rift__send_to_user", input: {} })}\n`,
    );
    res.end(
      `${JSON.stringify({ type: "result", turnId: r["turnId"], subtype: "success", isError: false })}\n`,
    );
  });
});

// +999 is an unassigned country code: never a real person (AGENTS.md).
const PHONE = "+99944440001";
let priya = "";

beforeAll(async () => {
  await new Promise<void>((r) => box.listen(0, r));
  const adminUrl = inject("adminUrl");
  priya = await seedUser(adminUrl, "Priya");
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), priya, PHONE],
    ],
  ]);
  configureWorker({
    db,
    turnTokenKey: KEY,
    toolhostUrl: "http://127.0.0.1:4700/mcp",
    box: { url: `http://127.0.0.1:${(box.address() as AddressInfo).port}`, token: BOX_TOKEN },
    workspaceRoot: "/workspace",
    devProvider: "claude",
    maxTurns: 8,
    wallClockMs: 60_000,
  });
  DBOS.setConfig({
    name: "rift-test",
    systemDatabaseUrl: adminUrl,
    systemDatabaseSchemaName: "dbos",
  });
  await DBOS.launch();
  await DBOS.registerQueue(TURN_QUEUE, turnQueueOptions(2));
});

afterAll(async () => {
  await DBOS.shutdown();
  await new Promise<void>((r) => box.close(() => r()));
  await pool.end();
});

const inbound = (id: string, text: string) =>
  withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: PHONE,
      channelMessageId: id,
      text,
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );

describe("conversation turn (ADR-0006, ADR-0016 §4)", () => {
  it("batches pending messages into one turn and drives the box with a scoped token", async () => {
    await inbound("a1", "Ava has swim on Fridays");
    const rec = await inbound("a2", "remind me Thursday to pack her kit");
    const conversationId = rec?.conversationId ?? "";
    const handle = await DBOS.startWorkflow(conversationTurn)(conversationId, priya);
    await handle.getResult();

    expect(received).toHaveLength(1);
    const req = received[0] ?? {};
    expect(req["prompt"]).toContain("Ava has swim on Fridays");
    expect(req["prompt"]).toContain("remind me Thursday");
    expect(req["cwd"]).toBe(`/workspace/members/${priya}`);
    expect(req["allowedTools"]).toContain("mcp__rift__send_to_user");
    const claims = await verifyTurnToken((req["mcp"] as { turnToken: string }).turnToken, KEY);
    expect(claims).toMatchObject({ userId: priya, conversationId, scope: { kind: "private" } });

    const turns = await withUser(db, priya, (tx) => tx.select().from(schema.turns));
    expect(turns.map((t) => t.status)).toEqual(["completed"]);
    const tagged = await withUser(db, priya, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.turnId, claims.turnId)),
    );
    expect(tagged).toHaveLength(2);
    const sessions = await withUser(db, priya, (tx) => tx.select().from(schema.cliSessions));
    expect(sessions.map((s) => s.resumeId)).toEqual(["sess-1"]);
  });

  it("resumes the CLI session on the next turn and does nothing when nothing is pending", async () => {
    const rec = await inbound("a3", "thanks!");
    await (
      await DBOS.startWorkflow(conversationTurn)(rec?.conversationId ?? "", priya)
    ).getResult();
    expect(received.at(-1)?.["resumeId"]).toBe("sess-1");
    const before = received.length;
    await (
      await DBOS.startWorkflow(conversationTurn)(rec?.conversationId ?? "", priya)
    ).getResult();
    expect(received).toHaveLength(before);
  });

  it("never calls the box twice for a turn recovered after a crash", async () => {
    const turnId = uuidv7();
    const rec = await inbound("a4", "hello?");
    await withUser(db, priya, (tx) =>
      tx.insert(schema.turns).values({
        id: turnId,
        userId: priya,
        conversationId: rec?.conversationId ?? "",
        provider: "claude",
        status: "running",
      }),
    );
    const before = received.length;
    const outcome = await callBox(priya, {
      turnId,
      conversationId: rec?.conversationId ?? "",
      scope: { kind: "private" },
      scopeKey: "me",
      provider: "claude",
      resumeId: null,
      prompt: "x",
      tainted: false,
    });
    expect(outcome).toMatchObject({ status: "interrupted", errorCode: "recovered" });
    expect(received).toHaveLength(before);
  });
});

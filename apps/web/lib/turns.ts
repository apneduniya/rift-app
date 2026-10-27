import { DBOSClient } from "@dbos-inc/dbos-sdk";
import { createPool } from "@rift/db";
import { config } from "./config";

/**
 * Starts a conversation turn on the worker's queue, like the gateway does for a new message
 * (apps/gateway/src/enqueue.ts). Used after an app is connected from a chat link, so Rift can
 * finish what the person asked. No-op without DBOS_DATABASE_URL.
 *
 * On Vercel, DBOS_DATABASE_URL is `rift_app` through PgBouncer in transaction mode (ADR-0031),
 * with only the grants an enqueue needs (`grantTurnEnqueue` in @rift/db). The pool is ours, not
 * DBOS's: TLS against the database CA, two connections, and none of the session-level `SET` DBOS
 * runs on connections of a pool it creates, which would leak across a transaction pooler.
 * The client never LISTENs; an enqueue is one transaction.
 */
const g = globalThis as unknown as { riftTurns?: Promise<DBOSClient> | undefined };

export async function enqueueTurn(conversationId: string, userId: string): Promise<void> {
  const url = process.env["DBOS_DATABASE_URL"];
  if (!url) return;
  g.riftTurns ??= DBOSClient.create({
    systemDatabaseUrl: url,
    systemDatabasePool: createPool(url, { max: 2, ca: config().databaseCa ?? undefined }),
    systemDatabaseSchemaName: "dbos",
    applicationName: "rift",
  });
  const client = await g.riftTurns;
  await client.enqueue(
    {
      queueName: "turns",
      workflowName: "conversationTurn",
      queuePartitionKey: conversationId,
      deduplicationID: `turn:${conversationId}`,
      duplicationPolicy: "return-existing",
    },
    conversationId,
    userId,
  );
}

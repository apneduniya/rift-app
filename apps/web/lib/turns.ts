import { DBOSClient } from "@dbos-inc/dbos-sdk";

/**
 * Starts a conversation turn on the worker's queue, like the gateway does for a new message
 * (apps/gateway/src/enqueue.ts). Used after an app is connected from a chat link, so Rift can
 * finish what the person asked. No-op without DBOS_DATABASE_URL.
 */
const g = globalThis as unknown as { riftTurns?: Promise<DBOSClient> | undefined };

export async function enqueueTurn(conversationId: string, userId: string): Promise<void> {
  const url = process.env["DBOS_DATABASE_URL"];
  if (!url) return;
  g.riftTurns ??= DBOSClient.create({
    systemDatabaseUrl: url,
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

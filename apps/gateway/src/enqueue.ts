import { DBOSClient } from "@dbos-inc/dbos-sdk";
import type { TurnEnqueuer } from "./gateway.js";

/**
 * Enqueues `conversationTurn` on the worker's "turns" queue, partitioned by conversation. A
 * second message within the delay joins the same pending turn (deduplication), which is how
 * quick follow-up messages are answered together.
 */
export async function dbosTurnEnqueuer(
  systemDatabaseUrl: string,
  batchDelaySeconds = 1,
): Promise<{ enqueue: TurnEnqueuer; close: () => Promise<void> }> {
  const client = await DBOSClient.create({
    systemDatabaseUrl,
    systemDatabaseSchemaName: "dbos",
    applicationName: "rift",
  });
  return {
    enqueue: async (conversationId, userId) => {
      await client.enqueue(
        {
          queueName: "turns",
          workflowName: "conversationTurn",
          queuePartitionKey: conversationId,
          deduplicationID: `turn:${conversationId}`,
          duplicationPolicy: "return-existing",
          delaySeconds: batchDelaySeconds,
        },
        conversationId,
        userId,
      );
    },
    close: () => client.destroy(),
  };
}

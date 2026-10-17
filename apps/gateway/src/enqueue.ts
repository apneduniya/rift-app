import { DBOSClient } from "@dbos-inc/dbos-sdk";
import type { TurnEnqueuer } from "./gateway.js";

/**
 * Enqueues `conversationTurn` on the worker's "turns" queue, partitioned by conversation. No batch
 * delay by default: a message arriving while a turn runs is picked up by the workflow's next loop,
 * and one arriving while a turn is still queued joins it (deduplication).
 */
export async function dbosTurnEnqueuer(
  systemDatabaseUrl: string,
  batchDelaySeconds = 0,
): Promise<{ enqueue: TurnEnqueuer; close: () => Promise<void> }> {
  const client = await DBOSClient.create({
    systemDatabaseUrl,
    systemDatabaseSchemaName: "dbos",
    applicationName: "rift",
  });
  return {
    enqueue: async (conversationId, userId, key) => {
      await client.enqueue(
        {
          queueName: "turns",
          workflowName: "conversationTurn",
          queuePartitionKey: conversationId,
          // A keyed turn (an attachment that just settled) never merges into one about to finish.
          deduplicationID: key ? `turn:${conversationId}:${key}` : `turn:${conversationId}`,
          duplicationPolicy: "return-existing",
          // Even `delaySeconds: 0` parks the workflow as DELAYED, which DBOS releases only once a second.
          ...(batchDelaySeconds > 0 ? { delaySeconds: batchDelaySeconds } : {}),
        },
        conversationId,
        userId,
      );
    },
    close: () => client.destroy(),
  };
}

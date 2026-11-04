import { DBOSClient } from "@dbos-inc/dbos-sdk";
import type { TurnEnqueuer } from "./gateway.js";

/**
 * How long a turn started by a forward waits, so the note people send with it ("can you sort
 * this out?") joins the same turn instead of being read as the answer to its reply (OT-003).
 */
export const FORWARD_WAIT_SECONDS = 3;

/** The most a forward may wait: more is a mistake (3000 meant as milliseconds), not a setting. */
export const MAX_FORWARD_WAIT_SECONDS = 30;

/**
 * `TURN_FORWARD_WAIT_SECONDS` as seconds. Unset or blank (a bare `TURN_FORWARD_WAIT_SECONDS=` in
 * an env file) is the default, not 0, so it can't turn the wait off by accident; "0" does.
 * Anything else that isn't a number of seconds up to MAX_FORWARD_WAIT_SECONDS is the default
 * too, flagged so it gets logged.
 */
export function parseForwardWait(raw: string | undefined): { seconds: number; invalid: boolean } {
  const text = raw?.trim();
  if (!text) return { seconds: FORWARD_WAIT_SECONDS, invalid: false };
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 && n <= MAX_FORWARD_WAIT_SECONDS
    ? { seconds: n, invalid: false }
    : { seconds: FORWARD_WAIT_SECONDS, invalid: true };
}

/** Seconds a new turn waits before it runs: a forward waits for its note, the rest don't. */
export function turnDelaySeconds(
  forward: boolean | undefined,
  batchDelaySeconds: number,
  forwardWaitSeconds: number,
): number {
  return forward ? Math.max(batchDelaySeconds, forwardWaitSeconds) : batchDelaySeconds;
}

/**
 * Enqueues `conversationTurn` on the worker's "turns" queue, partitioned by conversation. No batch
 * delay by default: a message arriving while a turn runs is picked up by the workflow's next loop,
 * and one arriving while a turn is still queued (or waiting) joins it (deduplication). A forward
 * waits `forwardWaitSeconds` first; plain messages still start at once.
 */
export async function dbosTurnEnqueuer(
  systemDatabaseUrl: string,
  { batchDelaySeconds = 0, forwardWaitSeconds = FORWARD_WAIT_SECONDS } = {},
): Promise<{ enqueue: TurnEnqueuer; close: () => Promise<void> }> {
  const client = await DBOSClient.create({
    systemDatabaseUrl,
    systemDatabaseSchemaName: "dbos",
    applicationName: "rift",
  });
  return {
    enqueue: async (conversationId, userId, { key, forward } = {}) => {
      const delaySeconds = turnDelaySeconds(forward, batchDelaySeconds, forwardWaitSeconds);
      await client.enqueue(
        {
          queueName: "turns",
          workflowName: "conversationTurn",
          queuePartitionKey: conversationId,
          // A keyed turn (an attachment that just settled) never merges into one about to finish.
          deduplicationID: key ? `turn:${conversationId}:${key}` : `turn:${conversationId}`,
          duplicationPolicy: "return-existing",
          // Even `delaySeconds: 0` parks the workflow as DELAYED, which DBOS releases only once a second.
          ...(delaySeconds > 0 ? { delaySeconds } : {}),
        },
        conversationId,
        userId,
      );
    },
    close: () => client.destroy(),
  };
}

/**
 * Turns queue: one turn at a time per conversation (partition), and at most `boxes` boxes busy at
 * once across all users (the plan's awake limit, ADR-0016 §6a worst-case protection).
 */
export const TURN_QUEUE = "turns";

export function turnQueueOptions(boxes: number) {
  return { partitionConcurrency: 1, concurrency: boxes, minPollingIntervalMs: 200 };
}

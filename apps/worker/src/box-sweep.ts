import { DBOS } from "@dbos-inc/dbos-sdk";
import { cfg } from "./turn.js";

/**
 * Box lifecycle (ADR-0016 §4): stop household boxes idle for 10 minutes and wake signed-in boxes
 * that have been stopped for days, before the substrate drops a stopped disk; delete the boxes of
 * closed families (ADR-0021 as built), never waking them. Destroys nothing else.
 */
async function boxSweepImpl(_scheduledAt: Date): Promise<void> {
  await DBOS.runStep(() => cfg().boxes.sweep(), { name: "boxSweep" });
}

export const boxSweep = DBOS.registerWorkflow(boxSweepImpl, { name: "boxSweep" });

import "server-only";
import type { Database } from "@rift/db";
import { getProgress } from "./onboarding";
import { currentStep, STEP_PATH } from "./steps";

/**
 * Where connecting (or reconnecting) a mail or calendar account returns: the accounts step while
 * signing up, the Connections page after.
 */
export async function accountsReturnPath(db: Database, userId: string): Promise<string> {
  const p = await getProgress(db, userId);
  return p && currentStep(p) === "done" ? "/connections" : STEP_PATH.accounts;
}

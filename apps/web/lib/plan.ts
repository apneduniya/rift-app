import "server-only";
import { BoxClient, BoxUnavailable, type Provider } from "./box";
import { config } from "./config";
import { db } from "./db";
import { recordConnectedPlan } from "./onboarding";

/**
 * S6 against the user's box (ADR-0016 §2–3). v1 has no box manager yet, so every user's sign-in
 * goes to the one box agent at BOX_AGENT_URL; a per-user box comes with the box manager.
 */
function box(): BoxClient | null {
  const b = config().box;
  return b ? new BoxClient(b.url, b.token) : null;
}

export type StartResult =
  | { kind: "connected"; planType: string | null }
  | { kind: "ineligible"; planType: string }
  | { kind: "started"; url: string; userCode: string | null }
  | { kind: "unavailable" };

/**
 * Starts the CLI's own sign-in. If the box is already signed in to this provider (a reconnect,
 * or a developer's own sign-in on the local box), connects without starting a new sign-in.
 */
export async function startPlanSignIn(userId: string, provider: Provider): Promise<StartResult> {
  const client = box();
  if (!client) return { kind: "unavailable" };
  try {
    const status = await client.status(provider);
    if (status.signedIn)
      return await recordConnectedPlan(db(), userId, provider, status.planType ?? null);
    const started = await client.start(provider);
    return { kind: "started", url: started.url, userCode: started.userCode ?? null };
  } catch (error) {
    if (error instanceof BoxUnavailable) return { kind: "unavailable" };
    throw error;
  }
}

/** Claude only: the code the user copied from Claude's page goes to the CLI, never stored. */
export async function sendPlanCode(code: string): Promise<boolean> {
  const client = box();
  if (!client) return false;
  try {
    await client.code(code);
    return true;
  } catch (error) {
    if (error instanceof BoxUnavailable) return false;
    throw error;
  }
}

export type PollResult =
  | { kind: "waiting" }
  | { kind: "connected"; planType: string | null }
  | { kind: "ineligible"; planType: string }
  | { kind: "unavailable" };

export async function pollPlan(userId: string, provider: Provider): Promise<PollResult> {
  const client = box();
  if (!client) return { kind: "unavailable" };
  try {
    const status = await client.status(provider);
    if (!status.signedIn) return { kind: "waiting" };
    return await recordConnectedPlan(db(), userId, provider, status.planType ?? null);
  } catch (error) {
    if (error instanceof BoxUnavailable) return { kind: "unavailable" };
    throw error;
  }
}

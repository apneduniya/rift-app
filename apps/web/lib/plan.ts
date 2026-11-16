import "server-only";
import { type Boxes, BoxUnavailable as NoBox } from "@rift/box-manager";
import { BoxClient, BoxUnavailable, type Provider } from "./box";
import { boxes } from "./boxes";
import { db } from "./db";
import { type PlanOutcome, recordConnectedPlan } from "./onboarding";

/**
 * S6 against the person's own sign-in in their household's box (ADR-0016 §1a, §2–3). The box is
 * created on first sign-in and started on demand by the box manager (BOX_MODE).
 */
export interface PlanDeps {
  boxes: () => Boxes;
  record: (userId: string, provider: Provider, planType: string | null) => Promise<PlanOutcome>;
  fetch?: typeof fetch;
}

const defaults: PlanDeps = {
  boxes,
  record: (userId, provider, planType) => recordConnectedPlan(db(), userId, provider, planType),
};

async function clientFor(userId: string, deps: PlanDeps): Promise<BoxClient | null> {
  try {
    const endpoint = await deps.boxes().forSignIn(userId);
    return new BoxClient(endpoint, userId, deps.fetch);
  } catch (error) {
    if (error instanceof NoBox) return null;
    throw error;
  }
}

export type StartResult =
  | { kind: "connected"; planType: string | null }
  | { kind: "ineligible"; planType: string }
  | { kind: "started"; url: string; userCode: string | null }
  | { kind: "unavailable" };

/**
 * Starts the CLI's own sign-in for this person. If they are already signed in to this provider in
 * their box (a reconnect after Rift lost track), connects without a new sign-in.
 */
export async function startPlanSignIn(
  userId: string,
  provider: Provider,
  deps: PlanDeps = defaults,
): Promise<StartResult> {
  const client = await clientFor(userId, deps);
  if (!client) return { kind: "unavailable" };
  try {
    const status = await client.status(provider);
    if (status.signedIn) return await deps.record(userId, provider, status.planType ?? null);
    // A family's first sign-in often lands on a box that has only just started, where the CLI can
    // miss the box's wait for its link. Once more is enough: the second link comes quickly.
    const started = await client.start(provider).catch((error: unknown) => {
      if (error instanceof BoxUnavailable) return client.start(provider);
      throw error;
    });
    return { kind: "started", url: started.url, userCode: started.userCode ?? null };
  } catch (error) {
    if (error instanceof BoxUnavailable) return { kind: "unavailable" };
    throw error;
  }
}

/**
 * Starts the person's box as soon as they reach the AI step, so the box is up by the time they tap
 * Connect and the sign-in link shows quickly (OT-110). On a fresh sign-up the box is brand new and
 * its first start is the slow part. Errors are ignored: Connect starts it again and reports them.
 */
export async function warmPlanBox(userId: string, deps: PlanDeps = defaults): Promise<void> {
  await deps
    .boxes()
    .forSignIn(userId)
    .catch(() => undefined);
}

/** Claude only: the code the user copied from Claude's page goes to their CLI, never stored. */
export async function sendPlanCode(
  userId: string,
  code: string,
  deps: PlanDeps = defaults,
): Promise<boolean> {
  const client = await clientFor(userId, deps);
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

export async function pollPlan(
  userId: string,
  provider: Provider,
  deps: PlanDeps = defaults,
): Promise<PollResult> {
  const client = await clientFor(userId, deps);
  if (!client) return { kind: "unavailable" };
  try {
    const status = await client.status(provider);
    if (!status.signedIn) return { kind: "waiting" };
    return await deps.record(userId, provider, status.planType ?? null);
  } catch (error) {
    if (error instanceof BoxUnavailable) return { kind: "unavailable" };
    throw error;
  }
}

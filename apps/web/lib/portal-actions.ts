import "server-only";
import { type PortalAction, signPortalAction } from "@rift/core";
import { z } from "zod";
import { config } from "./config";

/**
 * Asks the toolhost to act for the signed-in person (ADR-0010 §4 as built 2026-10-18): Yes or No
 * on an approval, or Undo. The portal never runs app actions itself (ADR-0019 decision 3); it
 * signs who and which row, and the toolhost loads, checks and runs it through the same code as
 * the chat. Call only with the user id from the DAL.
 */
export interface PortalActionResult {
  ok: boolean;
  message: string;
}

const Reply = z.object({ ok: z.boolean(), message: z.string().max(500) });

export const UNAVAILABLE = "That can't be done here right now. Answer Otie in your chat instead.";

export function portalActionsEnabled(): boolean {
  return config().portalActions !== null;
}

export async function askToolhost(
  userId: string,
  action: PortalAction,
  fetcher: typeof fetch = fetch,
): Promise<PortalActionResult> {
  const c = config().portalActions;
  if (!c) return { ok: false, message: UNAVAILABLE };
  const token = signPortalAction(userId, action, c.key, Date.now());
  try {
    const res = await fetcher(`${c.toolhostUrl}/portal`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(60_000),
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, message: UNAVAILABLE };
    const reply = Reply.safeParse(await res.json());
    return reply.success ? reply.data : { ok: false, message: UNAVAILABLE };
  } catch {
    return { ok: false, message: UNAVAILABLE };
  }
}

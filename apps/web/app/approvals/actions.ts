"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { askToolhost, type PortalActionResult } from "@/lib/portal-actions";

/**
 * Yes / No on the Approvals page, and Undo on Home. Server Actions are public endpoints: each one
 * re-checks the session and validates its input; the toolhost then loads the person's own card or
 * action and decides everything else (ADR-0010 §4). The client only ever names an id.
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

const Id = z.uuid();
const Answer = z.enum(["yes", "no"]);
const INVALID: PortalActionResult = { ok: false, message: "That didn't work. Reload the page." };

export async function answerApproval(id: unknown, answer: unknown): Promise<PortalActionResult> {
  const userId = await signedIn();
  const approvalId = Id.safeParse(id);
  const a = Answer.safeParse(answer);
  if (!approvalId.success || !a.success) return INVALID;
  const r = await askToolhost(userId, {
    op: "approval",
    approvalId: approvalId.data,
    answer: a.data,
  });
  refresh();
  return r;
}

export async function undoAction(id: unknown): Promise<PortalActionResult> {
  const userId = await signedIn();
  const executionId = Id.safeParse(id);
  if (!executionId.success) return INVALID;
  const r = await askToolhost(userId, { op: "undo", executionId: executionId.data });
  refresh();
  return r;
}

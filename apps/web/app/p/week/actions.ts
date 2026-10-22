"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { askToolhost, type PortalActionResult } from "@/lib/portal-actions";
import { refreshFamilyWeek } from "@/lib/week";

/**
 * Family Week's Server Actions. Public endpoints: each re-checks the session and validates its
 * input; who may change what is decided by the toolhost and the database (ADR-0022).
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin?next=week");
  return userId;
}

/** "Refresh": the worker reads everyone's calendars within a minute. */
export async function refreshWeek(): Promise<void> {
  const userId = await signedIn();
  await refreshFamilyWeek(db(), userId);
  refresh();
}

const Id = z.uuid();

/**
 * "Give to …" (another member) or "I'll take it" (the viewer's own member id): the same handover
 * as in chat (Adarsh, 2026-10-18). The click is the person's yes, recorded as an approval answered
 * on the portal; the toolhost sends the ask to the other person's own chat, and their yes there
 * changes the owner and colour and moves the event between calendars. A child profile is changed
 * directly by a parent.
 */
export async function handOver(item: unknown, member: unknown): Promise<PortalActionResult> {
  const userId = await signedIn();
  const itemId = Id.safeParse(item);
  const toMemberId = Id.safeParse(member);
  if (!itemId.success || !toMemberId.success)
    return { ok: false, message: "That didn't work. Reload the page." };
  const r = await askToolhost(userId, {
    op: "week_handover",
    itemId: itemId.data,
    toMemberId: toMemberId.data,
  });
  refresh();
  return r;
}

const Answer = z.enum(["yes", "no"]);

/**
 * "Take it" / "Not this time" (or, asked to give it, "Give it" / "Keep it") on an open ask that
 * waits for this person's yes: the same answer as in their chat. The toolhost checks that the ask
 * is open and theirs, changes the owner on a yes, and tells the asker in their own chat.
 */
export async function answerAsk(handover: unknown, answer: unknown): Promise<PortalActionResult> {
  const userId = await signedIn();
  const handoverId = Id.safeParse(handover);
  const a = Answer.safeParse(answer);
  if (!handoverId.success || !a.success)
    return { ok: false, message: "That didn't work. Reload the page." };
  const r = await askToolhost(userId, {
    op: "week_handover_answer",
    handoverId: handoverId.data,
    answer: a.data,
  });
  // No refresh here: the answer is shown first, then the page refreshes (AnswerButtons).
  return r;
}

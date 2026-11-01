"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { addTask, DUTY_AREAS, setAlerts, setDuty, tickTask } from "@/lib/tasks";

/**
 * Family tasks. Public endpoints: each re-checks the session and validates its input; the
 * database functions decide who may see and change which task and who may set who handles what.
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

export async function toggleTask(id: unknown, done: unknown): Promise<boolean> {
  const userId = await signedIn();
  const i = z.uuid().safeParse(id);
  const d = z.boolean().safeParse(done);
  if (!i.success || !d.success) return false;
  const ok = await tickTask(db(), userId, i.data, d.data);
  refresh();
  return ok;
}

export interface AddState {
  ok: boolean;
  error: string | null;
}

export async function addTaskForm(_prev: AddState, formData: FormData): Promise<AddState> {
  const userId = await signedIn();
  const title = z.string().trim().min(1).max(120).safeParse(formData.get("title"));
  const due = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .safeParse(formData.get("due") || null);
  if (!title.success) return { ok: false, error: "Write what needs doing." };
  if (!due.success) return { ok: false, error: "Pick a date, or leave it empty." };
  const id = await addTask(db(), userId, {
    title: title.data,
    due: due.data,
    private: formData.get("private") === "on",
  });
  if (!id) return { ok: false, error: "That didn't save. Try again." };
  refresh();
  return { ok: true, error: null };
}

const Area = z.enum(DUTY_AREAS.map((d) => d.area) as [string, ...string[]]);

export async function setDutyAction(area: unknown, who: unknown): Promise<boolean> {
  const userId = await signedIn();
  const a = Area.safeParse(area);
  const w = z.union([z.uuid(), z.literal("")]).safeParse(who);
  if (!a.success || !w.success) return false;
  const r = await setDuty(
    db(),
    userId,
    a.data as (typeof DUTY_AREAS)[number]["area"],
    w.data || null,
  );
  refresh();
  return r === "ok";
}

export async function setAlertsAction(on: unknown): Promise<boolean> {
  const userId = await signedIn();
  const o = z.boolean().safeParse(on);
  if (!o.success) return false;
  const ok = await setAlerts(db(), userId, o.data);
  refresh();
  return ok;
}

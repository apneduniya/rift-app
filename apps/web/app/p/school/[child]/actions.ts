"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { refreshSchool } from "@/lib/school";

/**
 * "Refresh" on a School page: a public endpoint, so it re-checks the session; the database
 * decides the family. The worker reads the family's school sources within a minute (ADR-0024).
 */
export async function refreshSchoolPage(): Promise<void> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  await refreshSchool(db(), userId);
  refresh();
}

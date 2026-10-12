import { sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { withUser } from "./dal.js";
import { aiPlans } from "./schema/index.js";

/** True if the user has a connected AI plan: their own, or one shared by their household. */
export async function hasConnectedPlan(db: Database, userId: string): Promise<boolean> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select({ id: aiPlans.id })
      .from(aiPlans)
      .where(sql`${aiPlans.status} = 'connected'`)
      .limit(1),
  );
  return rows.length > 0;
}

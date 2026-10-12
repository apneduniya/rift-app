import { ResultDocSchema, uuidv7 } from "@rift/core";
import { createPage, type Database, schema, withUser } from "@rift/db";
import { and, desc, eq, gt, isNotNull } from "drizzle-orm";

/**
 * "page" in reply to a routine update (updates-and-pages §3.4 fast path): code finds the latest
 * update sent in the last 3 days and turns it into a page, with no model call and no box wake.
 * Returns the reply text, or null if there's no recent update (the message then goes to the agent).
 */
export async function pageForLatestUpdate(
  db: Database,
  userId: string,
  pageBaseUrl: string,
  now = new Date(),
): Promise<string | null> {
  return withUser(db, userId, async (tx) => {
    const O = schema.outboxMessages;
    const [sent] = await tx
      .select({ runId: O.runId })
      .from(O)
      .where(
        and(
          isNotNull(O.runId),
          eq(O.status, "sent"),
          gt(O.createdAt, new Date(now.getTime() - 3 * 86_400_000)),
        ),
      )
      .orderBy(desc(O.createdAt))
      .limit(1);
    if (!sent?.runId) return null;
    const [run] = await tx
      .select()
      .from(schema.routineRuns)
      .where(eq(schema.routineRuns.id, sent.runId));
    const doc = ResultDocSchema.safeParse(run?.result);
    if (!run || !doc.success) return null;
    const expiresAt = new Date(now.getTime() + 30 * 86_400_000);
    const token = await createPage(tx, {
      id: uuidv7(),
      userId,
      doc: doc.data,
      title: doc.data.title,
      runId: run.id,
      expiresAt,
    });
    return `Here it is: ${pageBaseUrl}/p/${token}\nPrivate link; it stops working in 30 days.`;
  });
}

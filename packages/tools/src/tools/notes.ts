import { uuidv7 } from "@rift/core";
import { schema, withUser } from "@rift/db";
import { desc, sql } from "drizzle-orm";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { riftTool } from "../registry.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "./common.js";

const N = schema.notes;

export const noteSave = riftTool({
  name: "note_save",
  description: "Save a note for the user (an idea, a code for the gym locker, a gift idea).",
  input: z.strictObject({
    text: z.string().min(1).max(2000),
    tags: z.array(z.string().min(1).max(30)).max(5).optional(),
  }),
  policy: ownDescriptor("note.write"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const id = uuidv7();
    await withUser(ctx.db, ctx.claims.userId, (tx) =>
      tx
        .insert(N)
        .values({ id, userId: ctx.claims.userId, text: args.text, tags: args.tags ?? [] }),
    );
    return ok({ note_id: id });
  },
});

export const noteSearch = riftTool({
  name: "note_search",
  description: "Find the user's notes by words in them.",
  input: z.strictObject({ query: z.string().min(1).max(200) }),
  policy: ownDescriptor("memory.read"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
      tx
        .select({ id: N.id, text: N.text, tags: N.tags, createdAt: N.createdAt })
        .from(N)
        .where(
          sql`to_tsvector('simple', ${N.text}) @@ websearch_to_tsquery('simple', ${args.query}) or ${N.text} ilike ${`%${args.query.replace(/[%_]/g, "")}%`}`,
        )
        .orderBy(desc(N.createdAt))
        .limit(10),
    );
    return ok({
      notes: rows.map((n) => ({
        id: n.id,
        text: n.text,
        tags: n.tags,
        saved: n.createdAt.toISOString().slice(0, 10),
      })),
    });
  },
});

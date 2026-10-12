import { createHash, randomBytes } from "node:crypto";
import { ResultDocSchema, uuidv7 } from "@rift/core";
import { schema, withUser } from "@rift/db";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { riftTool } from "../registry.js";
import { formatLocal } from "../time.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "./common.js";

const P = schema.pages;
const DAY = 86_400_000;

/** A random, unguessable link token; only its SHA-256 is stored. */
function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: createHash("sha256").update(token).digest("hex") };
}

export const pagePublish = riftTool({
  name: "page_publish",
  description:
    "Turn something into a private web page the user can read on a bigger screen, print or forward (for example when they say 'make this a page'). Give either a document, or run_id of a routine update. Send them the link with send_to_user.",
  input: z
    .strictObject({
      doc: ResultDocSchema.optional(),
      run_id: z.string().uuid().optional(),
      expires_in_days: z.number().int().min(1).max(90).optional(),
    })
    .refine((a) => Boolean(a.doc) !== Boolean(a.run_id), "Give exactly one of doc or run_id."),
  // `page.publish` (to_self) is the planned capability (updates-and-pages §3.4); message.self until then.
  policy: ownDescriptor("message.self"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    if (!ctx.pageBaseUrl) return fail("Pages aren't available right now.");
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      let doc = args.doc;
      let runId: string | null = null;
      if (args.run_id) {
        const [run] = await tx
          .select()
          .from(schema.routineRuns)
          .where(eq(schema.routineRuns.id, args.run_id));
        const parsed = ResultDocSchema.safeParse(run?.result);
        if (!run || !parsed.success) return fail("That update has no content to publish.");
        doc = parsed.data;
        runId = run.id;
      }
      if (!doc) return fail("Nothing to publish.");
      const { token, hash } = newToken();
      const expiresAt = new Date(ctx.now.getTime() + (args.expires_in_days ?? 30) * DAY);
      const id = uuidv7();
      await tx.insert(P).values({
        id,
        userId: ctx.claims.userId,
        tokenHash: hash,
        runId,
        doc,
        title: doc.title,
        expiresAt,
      });
      return ok({
        page_id: id,
        url: `${ctx.pageBaseUrl}/p/${token}`,
        expires: formatLocal(expiresAt, ctx.timeZone),
      });
    });
  },
});

export const pageManage = riftTool({
  name: "page_manage",
  description: "List the user's pages, stop a link working (revoke), or keep it longer (extend).",
  input: z.strictObject({
    action: z.enum(["list", "revoke", "extend"]),
    page_id: z.string().uuid().optional(),
    days: z.number().int().min(1).max(90).optional(),
  }),
  policy: ownDescriptor("message.self"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      if (args.action === "list") {
        const rows = await tx
          .select()
          .from(P)
          .where(and(isNull(P.revokedAt), gt(P.expiresAt, ctx.now)))
          .orderBy(desc(P.createdAt))
          .limit(20);
        return ok({
          pages: rows.map((p) => ({
            id: p.id,
            title: p.title,
            expires: formatLocal(p.expiresAt, ctx.timeZone),
            views: p.viewCount,
          })),
        });
      }
      if (!args.page_id) return fail("Which page? Use page_manage with action list.");
      const [p] = await tx
        .select()
        .from(P)
        .where(and(eq(P.id, args.page_id), isNull(P.revokedAt)));
      if (!p) return fail("No live page with that id.");
      if (args.action === "revoke")
        await tx.update(P).set({ revokedAt: ctx.now }).where(eq(P.id, p.id));
      else
        await tx
          .update(P)
          .set({
            expiresAt: new Date(
              Math.max(p.expiresAt.getTime(), ctx.now.getTime()) + (args.days ?? 30) * DAY,
            ),
          })
          .where(eq(P.id, p.id));
      return ok({ page_id: p.id, done: args.action });
    });
  },
});

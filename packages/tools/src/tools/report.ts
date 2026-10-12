import { ResultDocSchema } from "@rift/core";
import { schema, withUser } from "@rift/db";
import { template } from "@rift/templates";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { riftTool } from "../registry.js";
import { ownDescriptor } from "./common.js";

/**
 * The only output of a routine run (updates-and-pages §3.4): the worker's gate decides whether and
 * when it reaches the user. Once per run; validated against the template's sections.
 */
export const routineReport = riftTool({
  name: "routine_report",
  description: "Finish this routine run with its outcome. Call exactly once, at the end.",
  input: z.strictObject({
    outcome: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("nothing_to_report"), reason: z.string().max(200) }),
      z.strictObject({
        kind: z.literal("result"),
        urgency: z.enum(["normal", "time_sensitive"]).default("normal"),
        doc: ResultDocSchema,
      }),
      z.strictObject({ kind: z.literal("blocked"), what_user_must_do: z.string().min(1).max(200) }),
    ]),
  }),
  policy: ownDescriptor("message.self"),
  async run(ctx, args) {
    const run = ctx.claims.run;
    if (run.kind !== "automation") return fail("Only for routine runs.");
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const RR = schema.routineRuns;
      const [current] = await tx
        .select()
        .from(RR)
        .where(and(eq(RR.turnId, ctx.claims.turnId), isNull(RR.outcome)));
      if (!current) return fail("This run has already been reported, or isn't a routine run.");
      const [routine] = await tx
        .select()
        .from(schema.routines)
        .where(eq(schema.routines.id, current.routineId));
      const t = template(routine?.templateSlug ?? "custom");
      const o = args.outcome;
      if (o.kind === "result" && t) {
        const allowed = new Set(t.output.sections.map((s) => s.key));
        const bad = o.doc.sections.find((s) => !allowed.has(s.key));
        if (bad) return fail(`Unknown section "${bad.key}". Use: ${[...allowed].join(", ")}.`);
        const missing = t.output.sections.find(
          (s) => s.required && !o.doc.sections.some((x) => x.key === s.key),
        );
        if (missing) return fail(`The "${missing.key}" section is required.`);
      }
      await tx
        .update(RR)
        .set(
          o.kind === "result"
            ? { outcome: "result", urgency: o.urgency, result: o.doc }
            : o.kind === "blocked"
              ? { outcome: "blocked", reason: o.what_user_must_do }
              : { outcome: "nothing_to_report", reason: o.reason },
        )
        .where(eq(RR.id, current.id));
      return ok({ recorded: o.kind });
    });
  },
});

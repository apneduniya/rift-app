import { PROFILE_REPORT_MAX_ITEMS, profileKey, ProfileReportItemSchema, uuidv7 } from "@rift/core";
import {
  type ProfileItemInput,
  type ProfileRef,
  schema,
  storeProfileItems,
  withUser,
} from "@rift/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { PROFILE_REPORT, riftTool } from "../registry.js";
import { ownDescriptor } from "./common.js";
import { CALENDAR_TOOLKITS, MAIL_TOOLKITS } from "./apps/shared.js";

/**
 * The only output of a profile scan (ADR-0023): what the person's own AI plan found in their
 * mail and calendars, as typed items for them to confirm. Code checks every source ref against
 * the scan's index (refs from an account removed meanwhile are dropped), counts the sources
 * itself and stores everything as `proposed`, visible to that person only. Once per scan.
 */
export const profileReport = riftTool({
  name: PROFILE_REPORT,
  description:
    "Finish this profile scan with what you found. Call exactly once, at the end; an empty list is fine.",
  input: z.strictObject({
    items: z.array(ProfileReportItemSchema).max(PROFILE_REPORT_MAX_ITEMS),
  }),
  // A report to the person themself, like routine_report: nothing is saved until they confirm.
  policy: ownDescriptor("message.self"),
  async run(ctx, args) {
    const run = ctx.claims.run;
    if (run.kind !== "profile_scan") return fail("Only for profile scans.");
    const connected = ctx.apps
      ? new Set(
          (
            await ctx.apps.accounts(ctx.claims.userId, [...MAIL_TOOLKITS, ...CALENDAR_TOOLKITS])
          ).map((a) => a.label.toLowerCase()),
        )
      : null;
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const S = schema.profileScans;
      const [scan] = await tx
        .select()
        .from(S)
        .where(
          and(eq(S.id, run.scanId), eq(S.status, "extracting"), eq(S.turnId, ctx.claims.turnId)),
        );
      if (!scan) return fail("This scan has already been reported.");
      const refs = (scan.refs ?? {}) as Record<string, ProfileRef>;
      const byKey = new Map<string, ProfileItemInput>();
      let dropped = 0;
      for (const item of args.items) {
        const sources = [...new Set(item.sources)]
          .map((r) => refs[r])
          .filter((r): r is ProfileRef => r !== undefined && r.id !== "")
          .filter((r) => !connected || connected.has(r.account.toLowerCase()));
        if (sources.length === 0) {
          dropped += 1;
          continue;
        }
        const key = profileKey(item.details);
        const existing = byKey.get(key);
        if (existing) {
          for (const s of sources)
            if (!existing.sources.some((x) => x.type === s.type && x.id === s.id))
              existing.sources.push({ ...s, quote: null });
          continue;
        }
        byKey.set(key, {
          id: uuidv7(),
          kind: item.details.kind,
          key,
          details: item.details,
          sources: sources.map((s, i) => ({ ...s, quote: i === 0 ? item.quote : null })),
        });
      }
      const count = await storeProfileItems(tx, {
        userId: ctx.claims.userId,
        scanId: scan.id,
        items: [...byKey.values()],
      });
      await tx
        .update(S)
        .set({ status: "ready", finishedAt: ctx.now, refs: null })
        .where(eq(S.id, scan.id));
      return ok({
        recorded: count,
        ...(dropped > 0 ? { skipped_without_valid_sources: dropped } : {}),
      });
    });
  },
});

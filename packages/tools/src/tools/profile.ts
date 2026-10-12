import { schema, withUser } from "@rift/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { fail, ok, type ToolContext } from "../context.js";
import { riftTool } from "../registry.js";
import { formatLocal } from "../time.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "./common.js";

function isTimeZone(zone: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
  } catch {
    return false;
  }
}

/** The person's own time zone, when they say where they are. Wins over every guess. */
export const setTimeZone = riftTool({
  name: "set_time_zone",
  description:
    "Change the user's time zone when they tell you where they are or that times are off. Use an IANA name, e.g. Asia/Kolkata, Asia/Dubai, Europe/London, America/New_York. Confirm the new local time to them.",
  input: z.strictObject({
    time_zone: z.string().min(3).max(64).describe("IANA time zone name"),
  }),
  policy: ownDescriptor("memory.write"),
  async run(ctx: ToolContext, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    if (!isTimeZone(args.time_zone) || !args.time_zone.includes("/")) {
      return fail("Use an IANA time zone name like Asia/Kolkata.");
    }
    await withUser(ctx.db, ctx.claims.userId, (tx) =>
      tx
        .update(schema.users)
        .set({ timeZone: args.time_zone, timeZoneSource: "user" })
        .where(eq(schema.users.id, ctx.claims.userId)),
    );
    return ok({ time_zone: args.time_zone, local_time_now: formatLocal(ctx.now, args.time_zone) });
  },
});

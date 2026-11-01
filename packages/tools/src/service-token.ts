import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

/**
 * Short-lived token for the worker's background jobs on the toolhost (ADR-0022): refresh a
 * family's week, write an accepted handover through to the calendars, or read one person's own
 * mail and calendars for their profile scan (ADR-0023). A different audience
 * from turn tokens, so a turn token (which a box holds) can never start one, and these can never
 * call tools over MCP.
 */
export const ServiceJobSchema = z.discriminatedUnion("job", [
  z.strictObject({ job: z.literal("week_refresh"), householdId: z.string().uuid() }),
  z.strictObject({ job: z.literal("week_handover"), handoverId: z.string().uuid() }),
  /** Read a family's school calendar links (ADR-0024). */
  z.strictObject({ job: z.literal("school_refresh"), householdId: z.string().uuid() }),
  /**
   * A parent's new school mail for one run of theirs (ADR-0024): returns the emails to read, never
   * stored. The worker then runs the model on the parent's own plan.
   */
  z.strictObject({
    job: z.literal("school_mail"),
    userId: z.string().uuid(),
    turnId: z.string().uuid(),
  }),
  /**
   * A person's new mail for one mail alert run (ADR-0034): returns the emails to read (none when
   * it isn't worth waking the box yet), never stored. The worker then runs the model on the
   * person's own plan. `startedAt`: their watch's start; `boxAwake`: the family's box is running.
   */
  z.strictObject({
    job: z.literal("mail_alerts"),
    userId: z.string().uuid(),
    turnId: z.string().uuid(),
    startedAt: z.iso.datetime(),
    boxAwake: z.boolean(),
  }),
  /** Read one person's own mail and calendars for their profile scan (ADR-0023). */
  z.strictObject({
    job: z.literal("profile_scan_read"),
    userId: z.string().uuid(),
    scanId: z.string().uuid(),
  }),
]);
export type ServiceJob = z.infer<typeof ServiceJobSchema>;

const ISSUER = "rift-worker";
const AUDIENCE = "rift-toolhost-jobs";
const TTL_SECONDS = 120;

function keyBytes(key: string): Uint8Array {
  if (key.length < 32) throw new RangeError("service token key must be at least 32 characters");
  return new TextEncoder().encode(key);
}

export async function signServiceToken(
  job: ServiceJob,
  key: string,
  now = Date.now(),
): Promise<string> {
  return new SignJWT({ j: ServiceJobSchema.parse(job) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(Math.floor(now / 1000) + TTL_SECONDS)
    .sign(keyBytes(key));
}

/** Throws if forged, expired, for another audience (a turn token) or malformed. */
export async function verifyServiceToken(
  token: string,
  key: string,
  now = Date.now(),
): Promise<ServiceJob> {
  const { payload } = await jwtVerify(token, keyBytes(key), {
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithms: ["HS256"],
    currentDate: new Date(now),
  });
  return ServiceJobSchema.parse(payload["j"]);
}

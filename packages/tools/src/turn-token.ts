import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

/**
 * Short-lived token the worker puts in a turn's MCP config (ADR-0016 §4). It names the user, the
 * turn, the memory scope and the conversation; the toolhost trusts nothing else about a call.
 */
export const TurnClaimsSchema = z.strictObject({
  userId: z.string().uuid(),
  turnId: z.string().uuid(),
  conversationId: z.string().uuid(),
  scope: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("private") }),
    z.strictObject({ kind: z.literal("group"), groupId: z.string().uuid() }),
  ]),
  /** Untrusted content (forward, group message, email) is in this turn's context. */
  tainted: z.boolean(),
  run: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("interactive") }),
    z.strictObject({
      kind: z.literal("automation"),
      routineId: z.string(),
      mode: z.enum(["do_it", "draft_for_me", "just_tell_me"]),
    }),
    /**
     * A parent's school mail read for the School page (ADR-0024): the turn may call only
     * `school_mail_items`. Unattended, untrusted content, nothing outward.
     */
    z.strictObject({ kind: z.literal("school_mail") }),
    /**
     * A person's new mail read for alerts (ADR-0034): the turn may call only `mail_alert`.
     * Unattended, untrusted content; what reaches anyone is rendered by code from typed slots.
     */
    z.strictObject({ kind: z.literal("mail_alerts") }),
    /**
     * A profile scan (ADR-0023): the person's own mail and calendar headers are in the prompt,
     * and the only tool it may call is `profile_report`, for this scan.
     */
    z.strictObject({ kind: z.literal("profile_scan"), scanId: z.string().uuid() }),
  ]),
});
export type TurnClaims = z.infer<typeof TurnClaimsSchema>;

const ISSUER = "rift-worker";
const AUDIENCE = "rift-toolhost";
export const TURN_TOKEN_TTL_SECONDS = 600;

function keyBytes(key: string): Uint8Array {
  if (key.length < 32) throw new RangeError("turn token key must be at least 32 characters");
  return new TextEncoder().encode(key);
}

export async function signTurnToken(
  claims: TurnClaims,
  key: string,
  now = Date.now(),
): Promise<string> {
  return new SignJWT({ c: TurnClaimsSchema.parse(claims) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(Math.floor(now / 1000) + TURN_TOKEN_TTL_SECONDS)
    .sign(keyBytes(key));
}

/** Throws if the token is forged, expired, for another audience or malformed. */
export async function verifyTurnToken(
  token: string,
  key: string,
  now = Date.now(),
): Promise<TurnClaims> {
  const { payload } = await jwtVerify(token, keyBytes(key), {
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithms: ["HS256"],
    currentDate: new Date(now),
  });
  return TurnClaimsSchema.parse(payload["c"]);
}

import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

/**
 * Short-lived tokens for the vault service's two plaintext paths (ADR-0017 as built):
 * - a **form token**, minted by the portal for the signed-in parent and posted with the add-login
 *   form straight to the vault service (the portal never sees the password). 10 minutes, single
 *   use (its nonce is recorded by `vault_store_item`), and the return path is one of a fixed set.
 * - a **task token**, minted by the worker for one browser task and handed to the browser runner,
 *   which presents it to fetch exactly that login for exactly that origin. The runner can't mint
 *   one; the vault service re-checks the task in the database on every fill.
 * - a **check token**, minted by the portal for the parent on a login-check page (Flow E1) and
 *   posted with a typed one-time code straight to the vault service, which hands the code to that
 *   task's runner once. Same key as the form token, its own audience.
 * Different audiences and keys, so none can stand in for another.
 */
const ISSUER_PORTAL = "rift-web";
const ISSUER_WORKER = "rift-worker";
const AUD_FORM = "rift-vault-form";
const AUD_TASK = "rift-vault-fill";
const AUD_CHECK = "rift-vault-check";
export const FORM_TOKEN_TTL_SECONDS = 600;
export const TASK_TOKEN_TTL_SECONDS = 20 * 60;
export const CHECK_TOKEN_TTL_SECONDS = 10 * 60;

/** Where the vault service may send the browser back to after a save. */
export const RETURN_PATHS = ["/vault", "/start/school"] as const;

const uuid = z.string().uuid();

export const FormClaimsSchema = z.strictObject({
  userId: uuid,
  householdId: uuid,
  memberId: uuid,
  platform: z.enum(["mims", "parents_gateway", "other"]),
  origin: z.string().regex(/^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/),
  label: z.string().min(1).max(80),
  /** The item id: new for an add, the existing one to replace a login (the envelope is bound to it). */
  itemId: uuid,
  nonce: uuid,
  useBy: z.enum(["parents", "me"]),
  returnTo: z.enum(RETURN_PATHS),
});
export type FormClaims = z.infer<typeof FormClaimsSchema>;

export const TaskClaimsSchema = z.strictObject({
  taskId: uuid,
  itemId: uuid,
  /** The login's saved origin; the vault only fills for exactly this. */
  origin: z.string().min(1),
});
export type TaskClaims = z.infer<typeof TaskClaimsSchema>;

export const CheckClaimsSchema = z.strictObject({
  userId: uuid,
  checkId: uuid,
  /** The task waiting on the check; the code goes to this task's runner only. */
  taskId: uuid,
});
export type CheckClaims = z.infer<typeof CheckClaimsSchema>;

function keyBytes(key: string): Uint8Array {
  if (key.length < 32) throw new RangeError("vault token key must be at least 32 characters");
  return new TextEncoder().encode(key);
}

async function sign(
  claims: object,
  key: string,
  iss: string,
  aud: string,
  ttl: number,
  now: number,
): Promise<string> {
  const iat = Math.floor(now / 1000);
  return new SignJWT({ c: claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ttl)
    .sign(keyBytes(key));
}

async function verify(token: string, key: string, iss: string, aud: string, now: number) {
  const { payload } = await jwtVerify(token, keyBytes(key), {
    issuer: iss,
    audience: aud,
    algorithms: ["HS256"],
    currentDate: new Date(now),
  });
  return payload["c"];
}

export async function signFormToken(
  claims: FormClaims,
  key: string,
  now = Date.now(),
): Promise<string> {
  return sign(
    FormClaimsSchema.parse(claims),
    key,
    ISSUER_PORTAL,
    AUD_FORM,
    FORM_TOKEN_TTL_SECONDS,
    now,
  );
}

/** Throws if forged, expired, for another audience or malformed. */
export async function verifyFormToken(
  token: string,
  key: string,
  now = Date.now(),
): Promise<FormClaims> {
  return FormClaimsSchema.parse(await verify(token, key, ISSUER_PORTAL, AUD_FORM, now));
}

export async function signTaskToken(
  claims: TaskClaims,
  key: string,
  now = Date.now(),
): Promise<string> {
  return sign(
    TaskClaimsSchema.parse(claims),
    key,
    ISSUER_WORKER,
    AUD_TASK,
    TASK_TOKEN_TTL_SECONDS,
    now,
  );
}

export async function verifyTaskToken(
  token: string,
  key: string,
  now = Date.now(),
): Promise<TaskClaims> {
  return TaskClaimsSchema.parse(await verify(token, key, ISSUER_WORKER, AUD_TASK, now));
}

export async function signCheckToken(
  claims: CheckClaims,
  key: string,
  now = Date.now(),
): Promise<string> {
  return sign(
    CheckClaimsSchema.parse(claims),
    key,
    ISSUER_PORTAL,
    AUD_CHECK,
    CHECK_TOKEN_TTL_SECONDS,
    now,
  );
}

export async function verifyCheckToken(
  token: string,
  key: string,
  now = Date.now(),
): Promise<CheckClaims> {
  return CheckClaimsSchema.parse(await verify(token, key, ISSUER_PORTAL, AUD_CHECK, now));
}

/** A masked username for the Vault page ("aa•••"); never more than two characters of it. */
export function usernameHint(username: string): string {
  const u = username.trim();
  const at = u.indexOf("@");
  const head = (at > 0 ? u.slice(0, at) : u).slice(0, 2);
  return `${head}•••${at > 0 ? u.slice(at) : ""}`;
}

import { z } from "zod";

/**
 * The browser runner's HTTP API (ADR-0018 as built): the worker starts one read in a browser VM
 * and polls it. Everything the runner returns is redacted inside the VM and validated again here,
 * because it comes from a VM that loaded untrusted pages: titles are short plain text, nothing
 * else crosses. No route accepts a script, a selector or a URL to visit: the reader is code.
 */
export const ReaderIdSchema = z.enum(["mims_sls"]);
export type ReaderId = z.infer<typeof ReaderIdSchema>;

export const StartTaskSchema = z.strictObject({
  taskId: z.string().uuid(),
  itemId: z.string().uuid(),
  reader: ReaderIdSchema,
  /** The login's saved origin (what the vault fills for). */
  origin: z.string().url(),
  /** Origins the browser may load; everything else is aborted. */
  allowedOrigins: z.array(z.string().url()).min(1),
  /** Dev and tests only: real origin → local fake portal origin. */
  originMap: z.record(z.string(), z.string()).optional(),
  vaultUrl: z.string().url(),
  /** Presented to the vault service to fetch exactly this login (never logged). */
  taskToken: z.string().min(1),
  /** The sign-in check after saving: sign in (and any login check), then stop; read nothing. */
  verifyOnly: z.boolean().optional(),
  /** How long to wait for the parent to finish a login check. */
  checkTimeoutMs: z
    .number()
    .int()
    .positive()
    .max(30 * 60_000),
});
export type StartTask = z.infer<typeof StartTaskSchema>;

const text = (max: number) =>
  z
    .string()
    .max(max * 4)
    .transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max));

export const PortalItemSchema = z.strictObject({
  kind: z.enum(["assignment", "test", "grade"]),
  title: text(200).pipe(z.string().min(1)),
  subject: text(80).nullable(),
  dueAt: z.string().datetime({ offset: true }).nullable(),
  status: z.enum(["due", "late", "done"]).nullable(),
  grade: text(40).nullable(),
  sourceLabel: text(60).pipe(z.string().min(1)),
  externalId: text(200).pipe(z.string().min(1)),
});
export type PortalItem = z.infer<typeof PortalItemSchema>;

/** Why a read stopped, as short codes (never page text). */
export const TaskErrorSchema = z.enum([
  "login_failed",
  "check_timeout",
  "captcha",
  "vault_refused",
  "blocked_origin",
  "redaction_blocked",
  "layout_changed",
  "cancelled",
  "error",
]);
export type TaskError = z.infer<typeof TaskErrorSchema>;

export const TaskStatusSchema = z.strictObject({
  taskId: z.string().uuid(),
  state: z.enum(["running", "waiting_check", "done", "failed"]),
  check: z.strictObject({ kind: z.enum(["singpass", "code", "captcha"]) }).optional(),
  items: z.array(PortalItemSchema).max(500).optional(),
  error: TaskErrorSchema.optional(),
});
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/** The vault service's answer to a fill. */
export const FillResponseSchema = z.strictObject({ username: z.string(), password: z.string() });
export type FillResponse = z.infer<typeof FillResponseSchema>;

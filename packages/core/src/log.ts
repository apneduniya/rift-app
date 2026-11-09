import { createHash } from "node:crypto";

/**
 * The user id as logs carry it: hashed (ADR-0013, conventions §5). A user id is a random UUID, so
 * the hash can't be reversed; whoever debugs with a known id computes the same value to find its
 * lines.
 */
export function logUserId(userId: string): string {
  return createHash("sha256").update(`otie:log:${userId}`).digest("hex").slice(0, 16);
}

/** An error's class and code for a log line, never its message: SDK messages can echo requests. */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[\w.:-]{1,60}$/.test(code)
    ? `${error.name}:${code}`
    : error.name;
}

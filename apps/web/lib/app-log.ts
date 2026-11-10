import "server-only";
import { logUserId } from "@rift/core";

export { errorKind } from "@rift/core";

/**
 * One JSON line per app-connection event, for the portal's logs on Vercel: metadata only
 * (ADR-0013): the hashed user id, the toolkit, a status or an error's class and code, never a
 * message (SDK messages can echo request details) or a token.
 */
export function logAppEvent(
  event: string,
  { userId, ...fields }: { userId: string } & Record<string, unknown>,
): void {
  process.stdout.write(`${JSON.stringify({ event, user: logUserId(userId), ...fields })}\n`);
}

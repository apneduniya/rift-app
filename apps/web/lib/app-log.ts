import "server-only";

/**
 * One JSON line per app-connection event, for the portal's logs on Vercel: metadata only
 * (ADR-0013): the user id, the toolkit, a status or an error's class and code, never a message
 * (SDK messages can echo request details) or a token.
 */
export function logAppEvent(event: string, fields: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ event, ...fields })}\n`);
}

export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[\w.-]{1,60}$/.test(code)
    ? `${error.name}:${code}`
    : error.name;
}

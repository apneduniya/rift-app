import { createHash } from "node:crypto";
import { ResultDocSchema } from "@rift/core";
import { viewPage, withSystem } from "@rift/db";
import { EXPIRED_PAGE, pageHeaders, renderPageHtml } from "@rift/render";
import { db } from "../../../lib/db";

/**
 * A private page Rift made (updates-and-pages §3.9). The link token is the only key: its SHA-256 is
 * looked up, and anything not live gets the same "expired" page, so the response says nothing about
 * whether a link ever existed. Rendered by our template with a strict CSP; no session involved.
 * Route handlers are dynamic by default with Cache Components, so nothing here is cached.
 */
const fmt = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone,
  }).format(d);

const expired = (): Response => new Response(EXPIRED_PAGE, { status: 404, headers: pageHeaders() });

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return expired();

  const hash = createHash("sha256").update(token).digest("hex");
  const page = await withSystem(db(), (tx) => viewPage(tx, hash));
  const doc = page ? ResultDocSchema.safeParse(page.doc) : null;
  if (!page || !doc?.success) return expired();

  const html = renderPageHtml(doc.data, {
    madeAt: fmt(page.createdAt, page.timeZone),
    expiresOn: fmt(page.expiresAt, page.timeZone),
  });
  return new Response(html, { status: 200, headers: pageHeaders() });
}

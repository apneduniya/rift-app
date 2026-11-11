/**
 * Where chat connect links point, and their key (ADR-0019: `PUBLIC_URL/c/<token>`). The portal
 * serves `/c/<token>`. The shared-pages host (`PAGE_BASE_URL`) serves only `/p/<token>`, and on
 * staging it sends every other path to the portal's home page, so a link built on it lost its
 * token and the person landed on their dashboard (OT-064). No portal URL means no links.
 */
export function connectLinksFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): { baseUrl: string; key: string } | undefined {
  const baseUrl = env["PUBLIC_URL"];
  const key = env["CONNECT_LINK_KEY"];
  return baseUrl && key ? { baseUrl, key } : undefined;
}

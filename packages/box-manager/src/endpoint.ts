/**
 * A resolved box agent: where it is, its secret, and the workspace root turn folders live under.
 * Server-side only; never logged, never sent to a browser or into model context.
 */
export interface BoxEndpoint {
  /** Rift's box id; null for the developer's shared box (BOX_MODE=shared). */
  boxId: string | null;
  url: string;
  token: string;
  /** Route secrets some providers' proxies need in the query string. Never log the URL. */
  query?: Readonly<Record<string, string>> | undefined;
  /**
   * Route secrets sent as headers on every request (Boat: `Cookie: _port_auth=<route token>`;
   * its `?_token=` form redirects and loses the cookie, spike 2026-10-18). Never logged.
   */
  headers?: Readonly<Record<string, string>> | undefined;
  workspaceRoot: string;
}

/** `path` under the endpoint's base URL, with its route secrets and `params` as the query. */
export function boxUrl(
  endpoint: Pick<BoxEndpoint, "url" | "query">,
  path: string,
  params: Readonly<Record<string, string>> = {},
): string {
  const url = new URL(endpoint.url);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  for (const [k, v] of Object.entries({ ...endpoint.query, ...params })) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * The box agent's auth headers plus the provider's route headers. The token goes in both
 * `Authorization` and `X-Rift-Box-Token`, in case a provider's proxy consumes `Authorization`
 * (Boat passes both through, spike 2026-10-18).
 */
export function boxHeaders(
  endpoint: Pick<BoxEndpoint, "token" | "headers">,
): Record<string, string> {
  return {
    ...endpoint.headers,
    authorization: `Bearer ${endpoint.token}`,
    "x-rift-box-token": endpoint.token,
  };
}

/**
 * `POST /accounts/remove`: deletes a member's sign-in and own folder from the box (they left the
 * family). True when the box agent says it is done (idempotent there); false on any failure.
 */
export async function boxRemoveAccount(
  endpoint: BoxEndpoint,
  account: string,
  timeoutMs = 15_000,
  f: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await f(boxUrl(endpoint, "/accounts/remove"), {
      method: "POST",
      headers: { ...boxHeaders(endpoint), "content-type": "application/json" },
      body: JSON.stringify({ account }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

/** `GET /health`: true when the box agent answers. No side effects. */
export async function boxHealthy(
  endpoint: BoxEndpoint,
  timeoutMs = 3_000,
  f: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await f(boxUrl(endpoint, "/health"), {
      headers: boxHeaders(endpoint),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

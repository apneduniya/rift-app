import { type BoxEndpoint, boxHeaders, boxUrl } from "@rift/box-manager";

/**
 * The box agent's sign-in endpoints (ADR-0016 §2), called server-side only with the box's own
 * secret, for one member's sign-in (`account`) inside their household's box. Results carry the
 * provider's sign-in URL and, for Codex, the device code the user types on OpenAI's page. Never a
 * token; the pasted Claude code is passed through and never stored or logged.
 */
export type Provider = "claude" | "codex";

export interface BoxStatus {
  signedIn: boolean;
  planType?: string | undefined;
}

export interface BoxStart {
  url: string;
  userCode?: string | undefined;
}

export class BoxUnavailable extends Error {}

export class BoxClient {
  constructor(
    private readonly endpoint: BoxEndpoint,
    private readonly account: string,
    private readonly f: typeof fetch = fetch,
  ) {}

  status(provider: Provider): Promise<BoxStatus> {
    return this.call<BoxStatus>("GET", "/auth/status", undefined, {
      provider,
      account: this.account,
    });
  }

  /**
   * The box waits up to 30 s for the CLI's sign-in link, after making the member's user; a first
   * sign-in on a new box can use all of it, so this call gets longer than the others.
   */
  start(provider: Provider): Promise<BoxStart> {
    return this.call<BoxStart>(
      "POST",
      "/auth/start",
      { provider, account: this.account },
      undefined,
      45_000,
    );
  }

  async code(code: string): Promise<void> {
    await this.call("POST", "/auth/code", { provider: "claude", account: this.account, code });
  }

  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
    params?: Record<string, string>,
    timeoutMs = 30_000,
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.f(boxUrl(this.endpoint, path, params), {
        method,
        headers: {
          ...boxHeaders(this.endpoint),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch {
      throw new BoxUnavailable("box agent unreachable");
    }
    if (!res.ok) throw new BoxUnavailable(`box agent ${path} → ${res.status}`);
    return (await res.json()) as T;
  }
}

/**
 * Plans Rift can run on (ADR-0005; PRD ON-5a). Free plans and ChatGPT Go don't include what Rift
 * needs. Unknown plan types are accepted: the CLI signed in, and the provider decides limits.
 */
const INELIGIBLE = new Set(["free", "go"]);

export function planEligible(planType: string | undefined | null): boolean {
  return !planType || !INELIGIBLE.has(planType.toLowerCase());
}

export function planLabel(provider: Provider, planType: string | null | undefined): string {
  const name = provider === "claude" ? "Claude" : "ChatGPT";
  if (!planType) return `${name} plan`;
  const t = planType.toLowerCase();
  return `${name} ${t.charAt(0).toUpperCase()}${t.slice(1)} plan`;
}

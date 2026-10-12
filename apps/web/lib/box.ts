/**
 * The box agent's sign-in endpoints (ADR-0016 §2), called server-side only with the box secret.
 * Results carry the provider's sign-in URL and, for Codex, the device code the user types on
 * OpenAI's page. Never a token; the pasted Claude code is passed through and never stored or logged.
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
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly f: typeof fetch = fetch,
  ) {}

  status(provider: Provider): Promise<BoxStatus> {
    return this.call<BoxStatus>("GET", `/auth/status?provider=${provider}`);
  }

  start(provider: Provider): Promise<BoxStart> {
    return this.call<BoxStart>("POST", "/auth/start", { provider });
  }

  async code(code: string): Promise<void> {
    await this.call("POST", "/auth/code", { provider: "claude", code });
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.f(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30_000),
        cache: "no-store",
      });
    } catch {
      throw new BoxUnavailable("box agent unreachable");
    }
    if (!res.ok) throw new BoxUnavailable(`box agent ${path.split("?")[0]} → ${res.status}`);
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

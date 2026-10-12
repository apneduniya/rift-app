import { describe, expect, it, vi } from "vitest";
import { BoxClient, BoxUnavailable, planEligible, planLabel } from "./box";
import { parseConfig } from "./config";
import { ComposioConnector, FakeConnector, mapStatus, UnavailableConnector } from "./composio";
import { pickConnector } from "./connector";
import {
  decodeFakeCode,
  encodeFakeCode,
  exchangeGoogleCode,
  googleAuthorizeUrl,
  newOAuthState,
} from "./google";
import { pkceChallenge, seal, unseal } from "./seal";

const KEY = "test-only-cookie-key-0123456789abcdef";

describe("sealed cookie values", () => {
  it("round-trip, and reject tampering, other keys and expiry", () => {
    const s = seal({ code: "RIFT7K2M", provider: "claude" }, KEY, 60, 1_000_000);
    expect(unseal(s, KEY, 1_000_000)).toMatchObject({ code: "RIFT7K2M", provider: "claude" });
    expect(unseal(s, `${KEY}x`, 1_000_000)).toBeNull();
    const [payload, mac] = s.split(".");
    const forged = Buffer.from(JSON.stringify({ code: "OTHER", exp: 9e9 })).toString("base64url");
    expect(unseal(`${forged}.${mac}`, KEY)).toBeNull();
    expect(unseal(`${payload}.`, KEY)).toBeNull();
    expect(unseal(s, KEY, 1_000_000 + 61_000)).toBeNull();
    expect(unseal(undefined, KEY)).toBeNull();
  });
});

const idToken = (claims: object) =>
  `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

const fetchWith = (claims: object) =>
  vi.fn<typeof fetch>(async () =>
    Response.json({ id_token: idToken(claims), access_token: "unused" }),
  );

describe("Continue with Google (sign-in only)", () => {
  it("asks only for openid, email and profile, with PKCE", () => {
    const oauth = newOAuthState();
    const url = new URL(
      googleAuthorizeUrl({
        clientId: "client.apps.example.com",
        redirectUri: "https://app.example.com/api/oauth/google/callback",
        oauth,
      }),
    );
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("code_challenge")).toBe(pkceChallenge(oauth.verifier));
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBeNull();
    expect(url.searchParams.get("state")).toBe(oauth.state);
  });

  it("checks the ID token's issuer, audience, expiry and nonce", async () => {
    const good = {
      iss: "https://accounts.google.com",
      aud: "client-1",
      exp: 2_000_000_000,
      nonce: "n1",
      sub: "1234",
      email: "maya@example.com",
      email_verified: true,
      name: "Maya Tan",
    };
    const input = {
      code: "c",
      verifier: "v",
      nonce: "n1",
      clientId: "client-1",
      clientSecret: "s",
      redirectUri: "https://app.example.com/cb",
      now: 1_900_000_000_000,
    };
    const ok = await exchangeGoogleCode({ ...input, fetch: fetchWith(good) });
    expect(ok).toEqual({ subject: "1234", email: "maya@example.com", name: "Maya Tan" });
    for (const bad of [
      { ...good, aud: "other" },
      { ...good, iss: "https://evil.example.com" },
      { ...good, nonce: "n2" },
      { ...good, exp: 1 },
      { ...good, email_verified: false },
    ]) {
      await expect(exchangeGoogleCode({ ...input, fetch: fetchWith(bad) })).rejects.toThrow();
    }
  });

  it("fake codes carry fictional people only", () => {
    const code = encodeFakeCode({ sub: "fake-1", email: "maya.tan@example.com", name: "Maya Tan" });
    expect(decodeFakeCode(code)).toEqual({
      subject: "fake-1",
      email: "maya.tan@example.com",
      name: "Maya Tan",
    });
    expect(
      decodeFakeCode(encodeFakeCode({ sub: "x", email: "a@gmail.com", name: "A" })),
    ).toBeNull();
    expect(decodeFakeCode("4/real-google-code")).toBeNull();
  });
});

describe("box agent client (ADR-0016 §2)", () => {
  it("sends the bearer token and the box contract's shapes", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const f = vi.fn<typeof fetch>(async (url, init) => {
      calls.push([String(url), init]);
      return Response.json(
        String(url).includes("status") ? { signedIn: true, planType: "max" } : { ok: true },
      );
    });
    const box = new BoxClient("http://box.local", "box-secret-token-1234567890", f);
    expect(await box.status("claude")).toEqual({ signedIn: true, planType: "max" });
    await box.code("pasted-code");
    expect(calls[0]?.[0]).toBe("http://box.local/auth/status?provider=claude");
    expect(new Headers(calls[0]?.[1]?.headers).get("authorization")).toBe(
      "Bearer box-secret-token-1234567890",
    );
    expect(calls[1]?.[0]).toBe("http://box.local/auth/code");
    expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual({
      provider: "claude",
      code: "pasted-code",
    });
  });

  it("reports an unreachable or failing box as unavailable", async () => {
    const down = new BoxClient("http://box.local", "t", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(down.status("codex")).rejects.toBeInstanceOf(BoxUnavailable);
    const failing = new BoxClient(
      "http://box.local",
      "t",
      async () => new Response("", { status: 500 }),
    );
    await expect(failing.start("claude")).rejects.toBeInstanceOf(BoxUnavailable);
  });

  it("knows which plans Rift can run on", () => {
    expect(planEligible("max")).toBe(true);
    expect(planEligible("plus")).toBe(true);
    expect(planEligible(undefined)).toBe(true);
    expect(planEligible("Free")).toBe(false);
    expect(planEligible("go")).toBe(false);
    expect(planLabel("claude", "pro")).toBe("Claude Pro plan");
    expect(planLabel("codex", null)).toBe("ChatGPT plan");
  });
});

describe("configuration", () => {
  const base = {
    DATABASE_URL: "postgres://x",
    CODE_HASH_KEY: "k".repeat(32),
    WEB_COOKIE_KEY: "c".repeat(32),
  };

  it("uses fake Google in development without a Google client, never in production", () => {
    expect(parseConfig(base).fakeGoogle).toBe(true);
    expect(parseConfig({ ...base, NODE_ENV: "production" }).fakeGoogle).toBe(false);
    expect(
      parseConfig({ ...base, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" }).fakeGoogle,
    ).toBe(false);
  });

  it("uses secure cookies over HTTPS", () => {
    expect(parseConfig({ ...base, PUBLIC_URL: "https://app.example.com" }).secureCookies).toBe(
      true,
    );
    expect(parseConfig(base).secureCookies).toBe(false);
    expect(parseConfig({ ...base, RIFT_WHATSAPP_NUMBER: "+999 0000 0000" }).whatsappNumber).toBe(
      "+99900000000",
    );
  });

  it("reads Composio settings per environment; managed sign-in never in production", () => {
    expect(parseConfig(base).fakeApps).toBe(true);
    expect(parseConfig(base).composio).toBeNull();
    const dev = parseConfig({
      ...base,
      COMPOSIO_API_KEY: "test-key",
      COMPOSIO_AUTH_CONFIG_GMAIL: "ac_gmail",
      COMPOSIO_AUTH_CONFIG_GOOGLECALENDAR: "ac_cal",
    });
    expect(dev.fakeApps).toBe(false);
    expect(dev.composio).toEqual({
      apiKey: "test-key",
      authConfigs: { gmail: "ac_gmail", googlecalendar: "ac_cal" },
      allowManaged: true,
    });
    expect(
      parseConfig({ ...base, COMPOSIO_API_KEY: "k", RIFT_ENV: "production" }).composio
        ?.allowManaged,
    ).toBe(false);
    expect(parseConfig({ ...base, COMPOSIO_API_KEY: "k", RIFT_DEV_FAKE_APPS: "1" }).fakeApps).toBe(
      true,
    );
  });

  it("refuses short keys", () => {
    expect(() => parseConfig({ ...base, CODE_HASH_KEY: "short" })).toThrow();
  });
});

describe("app connections (ADR-0019)", () => {
  it("map Composio statuses to connected / needs reconnecting / revoked", () => {
    expect(mapStatus("ACTIVE")).toBe("ok");
    expect(mapStatus("INITIATED")).toBe("pending");
    expect(mapStatus("EXPIRED")).toBe("needs_reauth");
    expect(mapStatus("FAILED")).toBe("needs_reauth");
    expect(mapStatus("REVOKED")).toBe("revoked");
  });

  it("are faked only in development; a deployed portal without a key fails visibly", async () => {
    const base = {
      DATABASE_URL: "postgres://x",
      CODE_HASH_KEY: "k".repeat(32),
      WEB_COOKIE_KEY: "c".repeat(32),
    };
    expect(pickConnector(parseConfig({ ...base, NODE_ENV: "production" }))).toBeInstanceOf(
      UnavailableConnector,
    );
    expect(pickConnector(parseConfig(base))).toBeInstanceOf(FakeConnector);
    expect(
      pickConnector(parseConfig({ ...base, NODE_ENV: "production", COMPOSIO_API_KEY: "k" })),
    ).toBeInstanceOf(ComposioConnector);
    await expect(new UnavailableConnector().start()).rejects.toThrow(/not configured/);
  });

  it("connect at once in development", async () => {
    const r = await new FakeConnector().start("user-1", "gmail");
    expect(r).toMatchObject({ kind: "connected" });
    expect(r.externalAccountId).toMatch(/^fake_gmail_/);
  });
});

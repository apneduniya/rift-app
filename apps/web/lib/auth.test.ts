import { describe, expect, it, vi } from "vitest";
import { BoxClient, BoxUnavailable, planEligible, planLabel } from "./box";
import { parseConfig } from "./config";
import { ComposioConnector, FakeConnector, mapStatus, UnavailableConnector } from "./composio";
import { pickConnector } from "./connector";
import {
  decodeFakeCode,
  encodeFakeCode,
  exchangeGoogleCode,
  googleAuthoritative,
  googleAuthorizeUrl,
  newOAuthState,
} from "./google";
import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { cookieName, expiredCookie } from "./names";
import { clientIp, sameOrigin } from "./request";
import { pkceChallenge, safeEqual, seal, unseal } from "./seal";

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
      hd: "example.com",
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
    expect(ok).toEqual({
      subject: "1234",
      email: "maya@example.com",
      emailVerified: true,
      name: "Maya Tan",
    });
    for (const bad of [
      { ...good, aud: "other" },
      { ...good, azp: "someone-else" },
      { ...good, iss: "https://evil.example.com" },
      { ...good, nonce: "n2" },
      { ...good, nonce: undefined },
      { ...good, exp: 1 },
    ]) {
      await expect(exchangeGoogleCode({ ...input, fetch: fetchWith(bad) })).rejects.toThrow();
    }
  });

  it("lets an unverified address sign in, but never vouches for it", async () => {
    const claims = {
      iss: "https://accounts.google.com",
      aud: "client-1",
      exp: 2_000_000_000,
      nonce: "n1",
      sub: "1234",
      email: "maya@example.com",
      email_verified: false,
      hd: "example.com",
    };
    const p = await exchangeGoogleCode({
      code: "c",
      verifier: "v",
      nonce: "n1",
      clientId: "client-1",
      clientSecret: "s",
      redirectUri: "https://app.example.com/cb",
      now: 1_900_000_000_000,
      fetch: fetchWith(claims),
    });
    expect(p.emailVerified).toBe(false);
  });

  it("trusts an address only where Google is authoritative: verified Gmail or Workspace", () => {
    expect(googleAuthoritative({ email: "Maya@Gmail.com", email_verified: true })).toBe(true);
    expect(
      googleAuthoritative({ email: "maya@work.example", email_verified: true, hd: "work.example" }),
    ).toBe(true);
    // A Google account made with someone's Outlook address: verified once, maybe not theirs now.
    expect(googleAuthoritative({ email: "maya@outlook.example", email_verified: true })).toBe(
      false,
    );
    expect(googleAuthoritative({ email: "maya@gmail.com", email_verified: false })).toBe(false);
    expect(googleAuthoritative({ email: "maya@gmail.com", email_verified: "true" })).toBe(false);
  });

  it("fake codes carry fictional people only", () => {
    const code = encodeFakeCode({ sub: "fake-1", email: "maya.tan@example.com", name: "Maya Tan" });
    expect(decodeFakeCode(code)).toEqual({
      subject: "fake-1",
      email: "maya.tan@example.com",
      emailVerified: true,
      name: "Maya Tan",
    });
    expect(
      decodeFakeCode(
        encodeFakeCode({ sub: "f", email: "x@example.com", name: "X", unverified: true }),
      )?.emailVerified,
    ).toBe(false);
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
    const endpoint = {
      boxId: "b1",
      url: "http://box.local",
      token: "box-secret-token-1234567890",
      workspaceRoot: "/w",
    };
    const box = new BoxClient(endpoint, "01a12c9a-3c49-7125-be96-9a19350e0001", f);
    expect(await box.status("claude")).toEqual({ signedIn: true, planType: "max" });
    await box.code("pasted-code");
    expect(calls[0]?.[0]).toBe(
      "http://box.local/auth/status?provider=claude&account=01a12c9a-3c49-7125-be96-9a19350e0001",
    );
    expect(new Headers(calls[0]?.[1]?.headers).get("authorization")).toBe(
      "Bearer box-secret-token-1234567890",
    );
    expect(calls[1]?.[0]).toBe("http://box.local/auth/code");
    expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual({
      provider: "claude",
      account: "01a12c9a-3c49-7125-be96-9a19350e0001",
      code: "pasted-code",
    });
  });

  it("reports an unreachable or failing box as unavailable", async () => {
    const endpoint = { boxId: null, url: "http://box.local", token: "t", workspaceRoot: "/w" };
    const down = new BoxClient(endpoint, "u1", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(down.status("codex")).rejects.toBeInstanceOf(BoxUnavailable);
    const failing = new BoxClient(endpoint, "u1", async () => new Response("", { status: 500 }));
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

  it("refuses every development shortcut in deployed production, whatever the flags say", () => {
    const prod = parseConfig({
      ...base,
      RIFT_ENV: "production",
      NODE_ENV: "production",
      RIFT_DEV_FAKE_GOOGLE: "1",
      RIFT_DEV_EMAIL_CODES: "1",
      RIFT_DEV_FAKE_PLAN: "1",
      RIFT_DEV_FAKE_APPS: "1",
      EMAIL_DEV_OUTBOX_DIR: "/tmp/outbox",
    });
    expect(prod).toMatchObject({
      fakeGoogle: false,
      devEmailCodes: false,
      fakePlan: false,
      fakeApps: false,
      production: true,
    });
    expect(prod.email.devOutboxDir).toBeNull();
    // `next start` locally (NODE_ENV=production, no RIFT_ENV) keeps explicit dev flags.
    expect(
      parseConfig({ ...base, NODE_ENV: "production", RIFT_DEV_EMAIL_CODES: "1" }).devEmailCodes,
    ).toBe(true);
    // With a Resend key, codes are emailed, never shown.
    expect(
      parseConfig({ ...base, RIFT_DEV_EMAIL_CODES: "1", RESEND_API_KEY: "re_x" }).devEmailCodes,
    ).toBe(false);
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

const h = (init: Record<string, string>) => new Headers(init);

describe("request checks", () => {
  it("accept only same-origin POSTs (CSRF)", () => {
    const url = "https://app.example.com";
    expect(sameOrigin(h({ origin: "https://app.example.com" }), url)).toBe(true);
    expect(sameOrigin(h({ origin: "https://evil.example.com" }), url)).toBe(false);
    expect(sameOrigin(h({ origin: "null" }), url)).toBe(false);
    expect(sameOrigin(h({ "sec-fetch-site": "same-origin" }), url)).toBe(true);
    expect(sameOrigin(h({ "sec-fetch-site": "cross-site" }), url)).toBe(false);
    expect(sameOrigin(h({}), url)).toBe(false);
  });

  it("take the client IP from the trusted header, else the last proxy hop", () => {
    expect(clientIp(h({ "cf-connecting-ip": "203.0.113.7" }), "cf-connecting-ip")).toBe(
      "203.0.113.7",
    );
    // A client can prepend anything to x-forwarded-for; the proxy appends the real address.
    expect(clientIp(h({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }), null)).toBe("203.0.113.9");
    expect(clientIp(h({}), null)).toBe("unknown");
  });

  it("compare OAuth state in constant time", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

const serialized = (name: string, path?: string) => {
  const jar = new ResponseCookies(new Headers());
  jar.set(expiredCookie(name, true, path));
  return jar.toString();
};

describe("cookie prefixes over HTTPS", () => {
  it("expire __Host-/__Secure- cookies with Secure, or browsers ignore the delete", () => {
    expect(serialized(cookieName("rift_google_pending", true))).toBe(
      "__Host-rift_google_pending=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=lax",
    );
    expect(serialized(cookieName("rift_oauth", true, true), "/api/oauth")).toContain(
      "__Secure-rift_oauth=; Path=/api/oauth; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure",
    );
    expect(cookieName("rift_signup", false)).toBe("rift_signup");
  });
});

import "server-only";
import { z } from "zod";

/**
 * Portal configuration, read once from the environment. Secrets stay server-side: nothing here
 * is ever passed to a Client Component except the public values picked out by the pages.
 */
const Env = z.object({
  DATABASE_URL: z.string().min(1),
  /**
   * PEM of the private CA behind the database endpoint's certificate (ADR-0031: the portal on
   * Vercel reaches PgBouncer over the internet). Set: TLS with verify-full against this CA only.
   */
  DATABASE_CA_PEM: z.string().includes("BEGIN CERTIFICATE").optional(),
  /** HMAC key for invites and WhatsApp link codes (same key as the gateway). */
  CODE_HASH_KEY: z.string().min(32),
  /** HMAC key for the portal's short-lived signed cookies (OAuth state, a pending invite). */
  WEB_COOKIE_KEY: z.string().min(32),
  /** The portal's own origin, e.g. https://app.heyotie.com (OAuth redirect URI base). */
  PUBLIC_URL: z.string().url().default("http://localhost:3000"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  RIFT_DEV_FAKE_GOOGLE: z.string().optional(),
  /** Microsoft identity platform app (OpenID Connect sign-in), `common` endpoint. */
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  RIFT_DEV_FAKE_MICROSOFT: z.string().optional(),
  RIFT_DEV_FAKE_PLAN: z.string().optional(),
  /** Composio (ADR-0019), server-side only. Auth configs: COMPOSIO_AUTH_CONFIG_<TOOLKIT>. */
  COMPOSIO_API_KEY: z.string().optional(),
  /** Development: connecting an app records it at once, without Composio. */
  RIFT_DEV_FAKE_APPS: z.string().optional(),
  /** "production" refuses Composio-managed auth (Rift's own OAuth apps only). */
  RIFT_ENV: z.string().optional(),
  /** Required when hosted (RIFT_ENV set); the simulator's number on a developer's machine. */
  RIFT_WHATSAPP_NUMBER: z.string().optional(),
  RIFT_WA_SIM_URL: z.string().url().optional(),
  /** Email (Resend, decided 2026-10-12). Without a key: dev outbox outside production. */
  RESEND_API_KEY: z.string().optional(),
  /** Required when hosted (RIFT_ENV set). */
  EMAIL_FROM: z.string().min(3).optional(),
  /** Signing secret of the Resend webhook (bounces and complaints), `whsec_…`. */
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  /** Signs "Stop reminders" links; the same key as the worker's (≥ 32 chars). */
  EMAIL_LINK_KEY: z.string().min(32).optional(),
  /** Signs one-tap "connect an app" links Otie sends in chat; same value as the toolhost's. */
  CONNECT_LINK_KEY: z.string().min(32).optional(),
  /**
   * The toolhost's base URL and the key the portal signs Approvals answers and Undo with (same
   * value as the toolhost's). Without both, the Approvals page sends people to their chat.
   */
  TOOLHOST_URL: z.string().url().optional(),
  PORTAL_ACTION_KEY: z.string().min(32).optional(),
  /** Development: also write outgoing email to this directory. */
  EMAIL_DEV_OUTBOX_DIR: z.string().optional(),
  /**
   * The header the edge proxy sets to the client's IP (e.g. `cf-connecting-ip` behind Cloudflare).
   * Unset: the last `x-forwarded-for` hop. Used only for rate limits, as a keyed hash.
   */
  TRUSTED_IP_HEADER: z.string().optional(),
  /**
   * The family Vault (ADR-0017, ADR-0025): the vault service's public URL, which the add-login and
   * check-code forms post to directly (the portal never receives a password), and the key the
   * portal signs those forms with (same value as the vault service's). Without both, saving
   * logins is off. The CSP's form-action allows this origin (next.config.ts, read at build).
   */
  VAULT_PUBLIC_URL: z.string().url().optional(),
  VAULT_FORM_KEY: z.string().min(32).optional(),
  NODE_ENV: z.string().optional(),
});

export interface Config {
  databaseUrl: string;
  /** The database endpoint's CA (PEM); null = the URL decides TLS. */
  databaseCa: string | null;
  codeHashKey: string;
  cookieKey: string;
  publicUrl: string;
  secureCookies: boolean;
  google: { clientId: string; clientSecret: string } | null;
  fakeGoogle: boolean;
  microsoft: { clientId: string; clientSecret: string } | null;
  fakeMicrosoft: boolean;
  fakePlan: boolean;
  composio: { apiKey: string; authConfigs: Record<string, string>; allowManaged: boolean } | null;
  fakeApps: boolean;
  whatsappNumber: string;
  waSimUrl: string | null;
  email: {
    resendApiKey: string | null;
    from: string;
    webhookSecret: string | null;
    linkKey: string | null;
    devOutboxDir: string | null;
  };
  /** Deployed production (`RIFT_ENV=production`): every development shortcut is off. */
  production: boolean;
  trustedIpHeader: string | null;
  connectLinkKey: string | null;
  /** Answering approvals and Undo on the portal (through the toolhost); null = in chat only. */
  portalActions: { toolhostUrl: string; key: string } | null;
  /** Saving Vault logins; null = off ("not set up here"). */
  vault: { publicUrl: string; formKey: string } | null;
}

/** "Continue with Google" is offered only with a real Google client or the dev fake. */
export function googleSignIn(c: Pick<Config, "google" | "fakeGoogle">): boolean {
  return Boolean(c.google) || c.fakeGoogle;
}

/** "Continue with Microsoft" likewise: a real Microsoft app registration or the dev fake. */
export function microsoftSignIn(c: Pick<Config, "microsoft" | "fakeMicrosoft">): boolean {
  return Boolean(c.microsoft) || c.fakeMicrosoft;
}

export function parseConfig(source: Record<string, string | undefined>): Config {
  const env = Env.parse(source);
  // `next start` sets NODE_ENV=production locally too, so deployed production is RIFT_ENV.
  // Development shortcuts (fake Google or Microsoft) are refused there whatever the flags say:
  // either would let anyone sign in as anyone.
  const deployed = env.RIFT_ENV === "production";
  const production = env.NODE_ENV === "production" || deployed;
  // Hosted anywhere (staging or production): no development shortcut and no placeholder value,
  // whatever the flags say. Real testers use staging.
  const hosted = Boolean(env.RIFT_ENV);
  const hostedValue = (name: "RIFT_WHATSAPP_NUMBER" | "EMAIL_FROM", dev: string): string => {
    const v = env[name];
    if (v) return v;
    if (hosted) throw new Error(`${name} must be set when RIFT_ENV is set`);
    return dev;
  };
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
      : null;
  // Fake Google only when asked for, or in development without a Google client.
  const fakeGoogle = !hosted && (env.RIFT_DEV_FAKE_GOOGLE === "1" || (!google && !production));
  const microsoft =
    env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET
      ? { clientId: env.MICROSOFT_CLIENT_ID, clientSecret: env.MICROSOFT_CLIENT_SECRET }
      : null;
  const fakeMicrosoft =
    !hosted && (env.RIFT_DEV_FAKE_MICROSOFT === "1" || (!microsoft && !production));
  const digits = hostedValue("RIFT_WHATSAPP_NUMBER", "+99900000000").replace(/\D/g, "");
  if (digits.length < 8) throw new Error("RIFT_WHATSAPP_NUMBER must be a full number");
  return {
    databaseUrl: env.DATABASE_URL,
    databaseCa: env.DATABASE_CA_PEM ?? null,
    codeHashKey: env.CODE_HASH_KEY,
    cookieKey: env.WEB_COOKIE_KEY,
    publicUrl: env.PUBLIC_URL.replace(/\/$/, ""),
    secureCookies: env.PUBLIC_URL.startsWith("https://"),
    google,
    fakeGoogle,
    microsoft,
    fakeMicrosoft,
    fakePlan: !hosted && env.RIFT_DEV_FAKE_PLAN === "1",
    composio: env.COMPOSIO_API_KEY
      ? {
          apiKey: env.COMPOSIO_API_KEY,
          authConfigs: authConfigsFrom(source),
          allowManaged: env.RIFT_ENV !== "production",
        }
      : null,
    fakeApps: !hosted && (env.RIFT_DEV_FAKE_APPS === "1" || (!env.COMPOSIO_API_KEY && !production)),
    whatsappNumber: `+${digits}`,
    waSimUrl: env.RIFT_WA_SIM_URL?.replace(/\/$/, "") ?? null,
    email: {
      resendApiKey: env.RESEND_API_KEY || null,
      from: hostedValue("EMAIL_FROM", "Otie <hello@otie.example.com>"),
      webhookSecret: env.RESEND_WEBHOOK_SECRET || null,
      linkKey: env.EMAIL_LINK_KEY ?? null,
      devOutboxDir: deployed ? null : (env.EMAIL_DEV_OUTBOX_DIR ?? null),
    },
    production: deployed,
    trustedIpHeader: env.TRUSTED_IP_HEADER?.toLowerCase() || null,
    connectLinkKey: env.CONNECT_LINK_KEY ?? null,
    portalActions:
      env.TOOLHOST_URL && env.PORTAL_ACTION_KEY
        ? { toolhostUrl: env.TOOLHOST_URL.replace(/\/$/, ""), key: env.PORTAL_ACTION_KEY }
        : null,
    vault:
      env.VAULT_PUBLIC_URL && env.VAULT_FORM_KEY
        ? { publicUrl: env.VAULT_PUBLIC_URL.replace(/\/$/, ""), formKey: env.VAULT_FORM_KEY }
        : null,
  };
}

/** COMPOSIO_AUTH_CONFIG_GMAIL=ac_… → { gmail: "ac_…" } (toolkit slugs are lower case). */
function authConfigsFrom(source: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    const m = /^COMPOSIO_AUTH_CONFIG_([A-Z0-9_]+)$/.exec(k);
    if (m?.[1] && v) out[m[1].toLowerCase()] = v;
  }
  return out;
}

let cached: Config | undefined;

export function config(): Config {
  cached ??= parseConfig(process.env);
  return cached;
}

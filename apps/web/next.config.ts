import type { NextConfig } from "next";

const dev = process.env["NODE_ENV"] === "development";
/**
 * The vault service's origin (ADR-0025): the add-login and check-code forms post there directly,
 * so the portal never receives a password. Read when the config loads (`next dev`, `next build`).
 */
const vaultOrigin = process.env["VAULT_PUBLIC_URL"]
  ? new URL(process.env["VAULT_PUBLIC_URL"]).origin
  : "";

/**
 * Shared result pages (PAGE_BASE_URL) on their own host, served by this app (ADR-0031: on Vercel,
 * the same project as the portal). That host serves only the token pages /p/<token>, which carry
 * no session and send their own strict headers. The signed-in live pages go to the portal, and
 * anything else to the portal's home: what Caddy did when the portal ran on the server. Read
 * when the config loads, like the vault origin; without both URLs (development) nothing changes.
 */
const portalUrl = process.env["PUBLIC_URL"]?.replace(/\/$/, "") ?? "";
const pagesHost = process.env["PAGE_BASE_URL"] ? new URL(process.env["PAGE_BASE_URL"]).host : "";
const pagesHostRedirects =
  portalUrl && pagesHost && new URL(portalUrl).host !== pagesHost
    ? [
        ...["/p/week", "/p/school/:child", "/p/trip/:id"].map((source) => ({
          source,
          has: [{ type: "host" as const, value: pagesHost }],
          destination: `${portalUrl}${source}`,
          statusCode: 302 as const,
        })),
        {
          // Everything but exactly /p/<token>.
          source: "/:path((?!p/[^/]+$).*)",
          has: [{ type: "host" as const, value: pagesHost }],
          destination: `${portalUrl}/`,
          statusCode: 302 as const,
        },
      ]
    : [];

/**
 * Content Security Policy. Not nonce-based: nonces need every page rendered per request, which
 * Cache Components' static shells and Partial Prefetching (ADR-0011) cannot do, so inline scripts
 * Next.js emits are allowed with 'unsafe-inline'. Everything else is locked to this origin: no
 * third-party scripts, no plugins, no framing, forms post only here and to the vault service. `style-src 'unsafe-inline'`
 * is needed for React `style` attributes. 'unsafe-eval' and ws: only in `next dev`.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self'${vaultOrigin ? ` ${vaultOrigin}` : ""}`,
  "frame-ancestors 'none'",
].join("; ");

/** The portal's security headers, on every page except shared token pages. */
const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  // Ignored by browsers over plain HTTP (local development), so always sent.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  // allow-popups: the AI step opens the provider's sign-in page in a tab it then points there.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
];

/**
 * ADR-0011: App Router, Cache Components with Partial Prefetching. Hosted on Vercel (ADR-0031);
 * the Docker image (standalone output) stays for running the portal anywhere else.
 */
const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Docker images build with NEXT_OUTPUT=standalone (ADR-0011); Vercel and `next start` don't.
  ...(process.env["NEXT_OUTPUT"] === "standalone" ? { output: "standalone" as const } : {}),
  poweredByHeader: false,
  // The box runtime spawns local box agents and talks to KMS: plain Node require, not bundled.
  serverExternalPackages: ["pg", "@dbos-inc/dbos-sdk", "@rift/box-runtime", "@rift/crypto"],
  // Sign-up moved from /onboarding/* to /start/* (Otie, 2026-10-17); sign-in resumes the step.
  async redirects() {
    return [
      ...pagesHostRedirects,
      { source: "/onboarding/:path*", destination: "/signin", permanent: false },
    ];
  },
  async headers() {
    return [
      // Not /p/<token>: shared result pages send their own, stricter headers (packages/render).
      { source: "/((?!p/).*)", headers: securityHeaders },
      // Live pages (ADR-0022) are portal pages: the same headers, never cached or indexed.
      ...["/p/week", "/p/school/:child", "/p/trip/:id"].map((source) => ({
        source,
        headers: [
          ...securityHeaders,
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      })),
    ];
  },
};

export default nextConfig;

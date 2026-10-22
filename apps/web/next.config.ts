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

/** ADR-0011: App Router, Cache Components with Partial Prefetching, self-hosted standalone. */
const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Docker images build with NEXT_OUTPUT=standalone (ADR-0011); local `next start` doesn't.
  ...(process.env["NEXT_OUTPUT"] === "standalone" ? { output: "standalone" as const } : {}),
  poweredByHeader: false,
  // The box runtime spawns local box agents and talks to KMS: plain Node require, not bundled.
  serverExternalPackages: ["pg", "@dbos-inc/dbos-sdk", "@rift/box-runtime", "@rift/crypto"],
  // Sign-up moved from /onboarding/* to /start/* (Otie, 2026-10-17); sign-in resumes the step.
  async redirects() {
    return [{ source: "/onboarding/:path*", destination: "/signin", permanent: false }];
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

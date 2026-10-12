import type { NextConfig } from "next";

/** ADR-0011: App Router, Cache Components with Partial Prefetching, self-hosted standalone. */
const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Docker images build with NEXT_OUTPUT=standalone (ADR-0011); local `next start` doesn't.
  ...(process.env["NEXT_OUTPUT"] === "standalone" ? { output: "standalone" as const } : {}),
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;

#!/usr/bin/env node
// Licence gate (ADR-0020 §5, conventions §7): fails when any installed dependency is under a
// copyleft or source-available licence, except the explicit runtime exceptions in ADR-0020:
// libsignal (GPL-3.0) and sharp's bundled libvips (LGPL-3.0). Uses pnpm's own licence listing
// (`pnpm licenses list --json`, read from the lockfile's installed packages), so no extra tool.
// Fonts are not npm packages and are not checked here: see ADR-0028 and the font list in
// conventions §7 (OFL 1.1, self-hosted through next/font, fonts only).
import { execFileSync } from "node:child_process";

/** Copyleft or source-available. `BSL-1.0` is the permissive Boost licence, so it is not matched. */
const DENY = /\b(?:A|L)?GPL|\bSSPL|\bBUSL|\bBSL-1\.1|Business Source|\bElastic|Commons Clause/i;

/** ADR-0020: exactly libsignal and the sharp/libvips packages (platform-specific names). */
const ALLOW = [/^libsignal$/, /^sharp$/, /^@img\/sharp-/];

const raw = execFileSync("pnpm", ["licenses", "list", "--json"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
/** @type {Record<string, Array<{ name: string; versions: string[] }>>} */
const byLicence = JSON.parse(raw);

const failures = [];
let allowed = 0;
for (const [licence, packages] of Object.entries(byLicence)) {
  if (!DENY.test(licence)) continue;
  for (const pkg of packages) {
    if (ALLOW.some((re) => re.test(pkg.name))) allowed += 1;
    else failures.push(`${pkg.name}@${pkg.versions.join(",")} (${licence})`);
  }
}

if (failures.length > 0) {
  process.stderr.write(
    `Licence check failed: these dependencies are under a licence that needs an ADR (conventions §7):\n` +
      failures.map((f) => `  - ${f}\n`).join(""),
  );
  process.exit(1);
}
process.stdout.write(`Licence check passed (${allowed} allowlisted per ADR-0020).\n`);

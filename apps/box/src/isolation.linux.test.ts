import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

/**
 * Separate system users per member, on real Linux (ADR-0026): builds a small Debian image, installs
 * the real helper with deploy/isolation/install.sh and runs test/isolation/scenario.sh as the box
 * agent would. Needs Docker; skipped without it (the macOS dev box has no per-user isolation).
 */
const run = promisify(execFile);
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const IMAGE = `rift-isolation-test:${createHash("sha256")
  .update(readFileSync(here("../test/isolation/Dockerfile")))
  .digest("hex")
  .slice(0, 12)}`;

const docker = await run("docker", ["info", "--format", "{{.ServerVersion}}"], {
  timeout: 10_000,
}).then(
  () => true,
  () => false,
);

describe.skipIf(!docker)("box isolation on Linux (Docker)", () => {
  it("keeps members' folders and sign-ins apart, shared plans included", async () => {
    // Built once per Dockerfile version; later runs skip the registry round trip.
    const present = await run("docker", ["image", "inspect", IMAGE]).then(
      () => true,
      () => false,
    );
    if (!present)
      await run("docker", ["build", "-q", "-t", IMAGE, here("../test/isolation")], {
        timeout: 300_000,
      });
    const { stdout } = await run(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        // sudo looks up its own host name; without this every call waits for DNS.
        "--hostname",
        "rift-box",
        "--add-host",
        "rift-box:127.0.0.1",
        "-v",
        `${here("../deploy/isolation")}:/src/isolation:ro`,
        "-v",
        `${here("../test/isolation")}:/src/test:ro`,
        IMAGE,
        "bash",
        "/src/test/scenario.sh",
      ],
      { timeout: 120_000 },
    );
    const lines = stdout.split("\n").filter((l) => /^(ok|FAIL) /.test(l));
    expect(lines.filter((l) => l.startsWith("FAIL"))).toEqual([]);
    expect(lines.length).toBeGreaterThanOrEqual(81);
    expect(stdout).toContain("\ndone");
  }, 480_000);
});

import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentBundleAt } from "./index.js";

describe("the box agent bundle (ADR-0037)", () => {
  it("is named by the SHA-256 of its bytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "bundle-"));
    const file = join(dir, "box-agent.tgz");
    writeFileSync(file, "bundle bytes");
    const sha = createHash("sha256").update("bundle bytes").digest("hex");
    expect(agentBundleAt(file)).toEqual({ data: Buffer.from("bundle bytes"), version: sha });
  });

  it("is off when unset, and a missing or empty bundle only warns", () => {
    const warned: string[] = [];
    const warn = (m: string) => warned.push(m);
    expect(agentBundleAt(undefined, warn)).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), "bundle-"));
    expect(agentBundleAt(dir, warn)).toBeUndefined();
    writeFileSync(join(dir, "empty.tgz"), "");
    expect(agentBundleAt(join(dir, "empty.tgz"), warn)).toBeUndefined();
    expect(warned).toHaveLength(2);
    expect(warned[0]).toContain("box_agent_bundle_missing");
  });
});

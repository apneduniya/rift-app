import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LocalBoxProvider } from "./index.js";

/** A stand-in box agent: answers /env with what it was started with (no CLI involved). */
const AGENT = `
import { createServer } from "node:http";
createServer((req, res) => {
  if (req.headers.authorization !== "Bearer " + process.env.BOX_AGENT_TOKEN) return res.writeHead(401).end();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ env: process.env, cwd: process.cwd() }));
}).listen(Number(process.env.PORT), "127.0.0.1");
`;

const root = mkdtempSync(join(tmpdir(), "rift-local-boxes-"));
const entry = join(mkdtempSync(join(tmpdir(), "rift-local-agent-")), "agent.mjs");
writeFileSync(entry, AGENT);
const provider = new LocalBoxProvider({
  root,
  agentEntry: entry,
  ports: { from: 4951, to: 4969 },
  env: {
    PATH: process.env["PATH"],
    CLAUDE_CONFIG_DIR: "/developer/.claude",
    ANTHROPIC_API_KEY: "sk-test-not-real",
  },
});
const created: Array<{ boxId: string; externalId: string }> = [];
afterAll(async () => {
  for (const b of created) await provider.destroy(b).catch(() => undefined);
});

async function info(boxId: string, externalId: string, token: string) {
  const { url } = await provider.endpoint({ boxId, externalId });
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(url, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1_000),
      });
      return (await res.json()) as { env: Record<string, string>; cwd: string };
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("agent never answered");
}

describe("LocalBoxProvider", { timeout: 20_000 }, () => {
  it("runs one agent per box with its own port, token, HOME and workspace", async () => {
    const a = { boxId: "01a12c9a-3c49-7125-be96-9a19350e1001", agentToken: "a".repeat(32) };
    const b = { boxId: "01a12c9a-3c49-7125-be96-9a19350e1002", agentToken: "b".repeat(32) };
    const ha = { boxId: a.boxId, ...(await provider.create(a)) };
    const hb = { boxId: b.boxId, ...(await provider.create(b)) };
    created.push(ha, hb);
    const ea = await provider.endpoint(ha);
    const eb = await provider.endpoint(hb);
    expect(ea.url).not.toBe(eb.url);
    expect(ea.workspaceRoot).toBe(join(root, a.boxId, "workspace"));

    const ia = await info(ha.boxId, ha.externalId, a.agentToken);
    expect(ia.env["WORKSPACE_ROOT"]).toBe(join(root, a.boxId, "workspace"));
    expect(ia.env["HOME"]).toBe(join(root, a.boxId, "home"));
    // The developer's sign-in and provider keys never reach a box.
    expect(ia.env["CLAUDE_CONFIG_DIR"]).toBeUndefined();
    expect(ia.env["ANTHROPIC_API_KEY"]).toBeUndefined();
    const ib = await info(hb.boxId, hb.externalId, b.agentToken);
    expect(ib.env["BOX_AGENT_TOKEN"]).toBe(b.agentToken);
  });

  it("stops, starts again on the same port, and destroys", async () => {
    const spec = { boxId: "01a12c9a-3c49-7125-be96-9a19350e1003", agentToken: "c".repeat(32) };
    const h = { boxId: spec.boxId, ...(await provider.create(spec)) };
    created.push(h);
    await info(h.boxId, h.externalId, spec.agentToken);
    const before = await provider.endpoint(h);
    expect(await provider.status(h)).toBe("running");
    await provider.stop(h);
    for (let i = 0; i < 50 && (await provider.status(h)) !== "stopped"; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(await provider.status(h)).toBe("stopped");
    await provider.start(h, spec);
    expect(await provider.status(h)).toBe("running");
    await info(h.boxId, h.externalId, spec.agentToken);
    expect((await provider.endpoint(h)).url).toBe(before.url);
    await provider.stop(h);
    // A closed family's box is deleted while stopped, never started for it; twice is harmless.
    await provider.destroy(h);
    expect(await provider.status(h)).toBe("missing");
    await provider.destroy(h);
    expect(await provider.status(h)).toBe("missing");
  });

  it("rejects relative paths and path-like box ids", () => {
    expect(
      () => new LocalBoxProvider({ root: "rel", agentEntry: entry, ports: { from: 1, to: 2 } }),
    ).toThrow(/absolute/);
    return expect(provider.status({ boxId: "../../etc", externalId: "x" })).rejects.toThrow(
      /bad box id/,
    );
  });
});

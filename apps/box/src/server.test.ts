import type { AddressInfo } from "node:net";
import type { AgentDriver, DriverEvent, TurnRequest } from "@rift/agent-driver";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createBoxAgent } from "./server.js";

const TOKEN = "test-only-box-agent-token-0123";
const tmpRoot = mkdtempSync(join(tmpdir(), "box-"));
const seen: TurnRequest[] = [];
const fake: AgentDriver = {
  provider: "claude",
  health: async () => ({
    ok: true,
    cliVersion: "2.1.296",
    pinnedVersion: "2.1.296",
    versionMatches: true,
  }),
  authStart: async () => ({ url: "https://claude.ai/oauth/authorize?x=1" }),
  authCode: vi.fn(async () => undefined),
  authStatus: async () => ({ signedIn: true, planType: "max" }),
  rateLimits: async () => undefined,
  async *turn(req: TurnRequest): AsyncIterable<DriverEvent> {
    seen.push(req);
    yield { type: "text_delta", turnId: req.turnId, text: "hi" } as DriverEvent;
    yield {
      type: "result",
      turnId: req.turnId,
      subtype: "success",
      isError: false,
      text: "done",
    } as DriverEvent;
  },
  cancel: vi.fn(async () => undefined),
  close: async () => undefined,
};

const server = createBoxAgent({
  token: TOKEN,
  workspaceRoot: tmpRoot,
  drivers: { claude: fake },
});
let base = "";
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const call = (path: string, init: RequestInit = {}, token = TOKEN) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
const turn = (over: Record<string, unknown> = {}) => ({
  provider: "claude",
  turnId: "01a12c9a-3c49-7125-be96-9a19350e659b",
  prompt: "hello",
  mode: "queue",
  cwd: `${tmpRoot}/members/u1`,
  mcp: { url: "http://127.0.0.1:4700/mcp", turnToken: "x".repeat(40) },
  allowedTools: ["mcp__rift__send_to_user"],
  maxTurns: 8,
  wallClockMs: 60_000,
  ...over,
});

describe("box agent (ADR-0016 §2)", () => {
  it("answers only the box manager", async () => {
    expect((await call("/health", {}, "wrong-token-wrong-token-xx")).status).toBe(401);
    expect((await call("/health")).status).toBe(200);
  });

  it("reports sign-in status without tokens", async () => {
    expect(await (await call("/auth/status?provider=claude")).json()).toEqual({
      signedIn: true,
      planType: "max",
    });
  });

  it("streams a turn as NDJSON ending in one result", async () => {
    const res = await call("/turn", { method: "POST", body: JSON.stringify(turn()) });
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string });
    expect(lines.map((l) => l.type)).toEqual(["text_delta", "result"]);
    expect(seen.at(-1)?.cwd).toBe(`${tmpRoot}/members/u1`);
  });

  it("keeps turns inside the workspace", async () => {
    for (const cwd of ["/etc", tmpRoot, `${tmpRoot}/../root`, "members/u1"]) {
      expect(
        (await call("/turn", { method: "POST", body: JSON.stringify(turn({ cwd })) })).status,
      ).toBe(400);
    }
  });

  it("rejects malformed turns and unknown providers", async () => {
    expect(
      (await call("/turn", { method: "POST", body: JSON.stringify(turn({ maxTurns: 500 })) }))
        .status,
    ).toBe(400);
    expect(
      (await call("/turn", { method: "POST", body: JSON.stringify(turn({ provider: "codex" })) }))
        .status,
    ).toBe(404);
  });

  it("passes the Claude code to the CLI and cancels turns", async () => {
    expect(
      (
        await call("/auth/code", {
          method: "POST",
          body: JSON.stringify({ provider: "claude", code: "abcd-1234" }),
        })
      ).status,
    ).toBe(200);
    expect(fake.authCode).toHaveBeenCalledWith("abcd-1234");
    await call("/cancel", {
      method: "POST",
      body: JSON.stringify({ provider: "claude", turnId: "01a12c9a-3c49-7125-be96-9a19350e659b" }),
    });
    expect(fake.cancel).toHaveBeenCalled();
  });
});

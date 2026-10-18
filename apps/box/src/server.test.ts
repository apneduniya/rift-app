import type { AddressInfo } from "node:net";
import type { AgentDriver, DriverEvent, TurnRequest } from "@rift/agent-driver";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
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

const accounts: string[] = [];
const server = createBoxAgent({
  token: TOKEN,
  workspaceRoot: tmpRoot,
  drivers: (account) => {
    accounts.push(account);
    return { claude: fake };
  },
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

  it("accepts photos for Codex only from the turn's own folder (ADR-0014)", async () => {
    const ok = turn({ images: [`${tmpRoot}/members/u1/inbox/m.jpg`] });
    expect((await call("/turn", { method: "POST", body: JSON.stringify(ok) })).status).toBe(200);
    expect(seen.at(-1)?.images).toEqual([`${tmpRoot}/members/u1/inbox/m.jpg`]);
    for (const p of [
      `${tmpRoot}/members/u2/inbox/m.jpg`,
      `${tmpRoot}/members/u1/../u2/x.jpg`,
      "inbox/m.jpg",
    ]) {
      const bad = turn({ images: [p] });
      expect((await call("/turn", { method: "POST", body: JSON.stringify(bad) })).status).toBe(400);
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

  it("uses each member's own sign-in and confines turns to their folder (ADR-0016 §1a)", async () => {
    const asha = "01a12c9a-3c49-7125-be96-9a19350e0001";
    const ravi = "01a12c9a-3c49-7125-be96-9a19350e0002";
    mkdirSync(join(tmpRoot, "members", ravi), { recursive: true });
    mkdirSync(join(tmpRoot, "groups", "g1"), { recursive: true });
    accounts.length = 0;
    await call(`/auth/status?provider=claude&account=${asha}`);
    await call("/auth/start", {
      method: "POST",
      body: JSON.stringify({ provider: "claude", account: ravi }),
    });
    expect(accounts).toEqual([asha, ravi]);
    // Ravi's turn on Asha's shared sign-in, in Ravi's folder.
    const res = await call("/turn", {
      method: "POST",
      body: JSON.stringify(turn({ account: asha, cwd: join(tmpRoot, "members", ravi) })),
    });
    await res.text();
    expect(accounts.at(-1)).toBe(asha);
    const deny = seen.at(-1)?.denyPaths ?? [];
    expect(deny).toEqual(
      expect.arrayContaining([join(tmpRoot, "accounts"), join(tmpRoot, "groups", "g1")]),
    );
    expect(deny).not.toContain(join(tmpRoot, "members", ravi));
    expect((await call("/auth/status?provider=claude&account=not-a-uuid")).status).toBe(404);
    // Only members' and groups' folders are turn folders.
    const bad = turn({ cwd: join(tmpRoot, "accounts", asha) });
    expect((await call("/turn", { method: "POST", body: JSON.stringify(bad) })).status).toBe(400);
  });

  it("also accepts the token in X-Rift-Box-Token (for proxies that consume Authorization)", async () => {
    const res = await fetch(`${base}/health`, { headers: { "x-rift-box-token": TOKEN } });
    expect(res.status).toBe(200);
  });
});

describe("GET /metrics (dynamic sizing)", () => {
  it("reports memory and what is in flight, to the box manager only", async () => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const slow: AgentDriver = {
      ...fake,
      authStatus: async () => ({ signedIn: false }),
      async *turn(req: TurnRequest): AsyncIterable<DriverEvent> {
        await gate;
        yield {
          type: "result",
          turnId: req.turnId,
          subtype: "success",
          isError: false,
          text: "",
        } as DriverEvent;
      },
    };
    const memory = {
      read: () => ({
        uptimeSeconds: 5,
        memory: { totalBytes: 4e9, usedBytes: 1e9, peakUsedBytes: 2e9, peakPressure: null },
        oomKills: 0,
      }),
    };
    const agent = createBoxAgent({
      token: TOKEN,
      workspaceRoot: tmpRoot,
      drivers: () => ({ claude: slow }),
      transcriber: { transcribe: async () => ({ status: "unavailable" }), pending: 2 },
      memory,
    });
    await new Promise<void>((r) => agent.listen(0, r));
    const url = `http://127.0.0.1:${(agent.address() as AddressInfo).port}`;
    const get = (path: string, init: RequestInit = {}, token = TOKEN) =>
      fetch(`${url}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      });
    const busy = async () =>
      ((await (await get("/metrics")).json()) as { busy: Record<string, number> }).busy;
    try {
      expect((await get("/metrics", {}, "wrong-token-wrong-token-xx")).status).toBe(401);
      expect(await (await get("/metrics")).json()).toEqual({
        ...memory.read(),
        busy: { turns: 0, transcriptions: 2, signIns: 0 },
      });

      const running = get("/turn", { method: "POST", body: JSON.stringify(turn()) });
      await vi.waitFor(async () => expect((await busy()).turns).toBe(1));
      release();
      await (await running).text();
      expect((await busy()).turns).toBe(0);

      await get("/auth/start", { method: "POST", body: JSON.stringify({ provider: "claude" }) });
      expect((await busy()).signIns).toBe(1);
      await get("/auth/code", {
        method: "POST",
        body: JSON.stringify({ provider: "claude", code: "abcd-1234" }),
      });
      expect((await busy()).signIns).toBe(0);
    } finally {
      await new Promise<void>((r) => agent.close(() => r()));
    }
    // Without a memory watch (older wiring) there is no /metrics.
    expect((await call("/metrics")).status).toBe(404);
  });
});

describe("POST /accounts/remove (leaving a family, ADR-0021 as built)", () => {
  const root = mkdtempSync(join(tmpdir(), "box-rm-"));
  const forgotten: string[] = [];
  const agent = createBoxAgent({
    token: TOKEN,
    workspaceRoot: root,
    drivers: () => ({ claude: fake }),
    forgetAccount: async (account) => void forgotten.push(account),
  });
  let url = "";
  beforeAll(async () => {
    await new Promise<void>((r) => agent.listen(0, r));
    url = `http://127.0.0.1:${(agent.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => agent.close(() => r())));
  const remove = (body: unknown, at = url, token = TOKEN) =>
    fetch(`${at}/accounts/remove`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const leaver = "01a12c9a-3c49-7125-be96-9a19350e0a01";
  const stays = "01a12c9a-3c49-7125-be96-9a19350e0a02";

  it("deletes the member's sign-in and own folder, stops their CLIs, and nobody else's", async () => {
    for (const id of [leaver, stays]) {
      mkdirSync(join(root, "accounts", id, ".claude"), { recursive: true });
      mkdirSync(join(root, "members", id, "inbox"), { recursive: true });
    }
    expect((await remove({ account: leaver })).status).toBe(200);
    expect(forgotten).toEqual([leaver]);
    expect(existsSync(join(root, "accounts", leaver))).toBe(false);
    expect(existsSync(join(root, "members", leaver))).toBe(false);
    expect(existsSync(join(root, "accounts", stays, ".claude"))).toBe(true);
    expect(existsSync(join(root, "members", stays, "inbox"))).toBe(true);
    // Idempotent: already gone is fine.
    expect((await remove({ account: leaver })).status).toBe(200);
  });

  it("needs the box token and a user id, never a path or the default account", async () => {
    expect((await remove({ account: leaver }, url, "wrong-token-wrong-token-xx")).status).toBe(401);
    for (const account of ["default", "../accounts", `${leaver}/..`, "", null]) {
      expect((await remove({ account })).status).toBe(400);
    }
    expect((await remove({ account: leaver, extra: 1 })).status).toBe(400);
    expect(existsSync(join(root, "accounts", stays))).toBe(true);
  });

  it("is refused where accounts aren't removable (the developer's shared box)", async () => {
    mkdirSync(join(tmpRoot, "accounts", leaver), { recursive: true });
    expect((await remove({ account: leaver }, base)).status).toBe(409);
    expect(existsSync(join(tmpRoot, "accounts", leaver))).toBe(true);
  });
});

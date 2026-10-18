import type { ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import type { AgentDriver, DriverEvent, TurnRequest } from "@rift/agent-driver";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Isolation, isolationMode, isolationUsers, scopeOf } from "./isolation.js";
import { createBoxAgent } from "./server.js";

const A = "0199f0a1-0000-7000-8000-00000000000a";
const B = "0199f0a1-0000-7000-8000-00000000000b";
const G = "0199f0a1-0000-7000-8000-0000000000aa";
const ROOT = "/home/user/workspace";

async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
}

describe("scopeOf", () => {
  it("accepts exactly members/<id> or groups/<id>", () => {
    expect(scopeOf(ROOT, `${ROOT}/members/${A}`)).toEqual({ kind: "members", id: A });
    expect(scopeOf(ROOT, `${ROOT}/groups/${G}`)).toEqual({ kind: "groups", id: G });
    for (const p of [
      ROOT,
      `${ROOT}/members`,
      `${ROOT}/members/${A}/inbox`,
      `${ROOT}/accounts/${A}`,
      `${ROOT}/members/not-an-id`,
      `${ROOT}/members/${A.toUpperCase()}`,
      `${ROOT}/members/../accounts/${A}`,
      `members/${A}`,
    ])
      expect(scopeOf(ROOT, p)).toBeNull();
  });
});

describe("isolationMode", () => {
  it("is off for development, users when set, and never silently off in production", () => {
    expect(isolationMode({})).toBe("off");
    expect(isolationMode({ BOX_ISOLATION: "users" })).toBe("users");
    expect(isolationMode({ BOX_ISOLATION: "off", NODE_ENV: "production" })).toBe("off");
    expect(() => isolationMode({ NODE_ENV: "production" })).toThrow(/BOX_ISOLATION/);
    expect(() => isolationMode({ BOX_ISOLATION: "on" })).toThrow(/BOX_ISOLATION/);
  });
});

describe("isolationUsers", () => {
  const spawned: { command: string; args: readonly string[]; cwd: unknown }[] = [];
  const helperCalls: string[][] = [];
  let failNext = false;
  const iso = isolationUsers({
    root: ROOT,
    exec: async (args) => {
      helperCalls.push([...args]);
      if (failNext) {
        failNext = false;
        throw new Error("helper failed");
      }
    },
    spawn: (command, args, options) => {
      spawned.push({ command, args, cwd: options.cwd });
      return {} as ChildProcess;
    },
  });

  it("starts a turn's CLI through sudo and the helper as the sign-in's user in the turn folder", () => {
    const rt = iso.runtime(A);
    rt?.spawn?.(
      "claude",
      [
        "--print",
        "--settings",
        "/tmp/rift-args/rift-claude-args-Ab12Cd/1-settings.json",
        "--mcp-config",
        "/tmp/rift-args/rift-claude-args-Ab12Cd/0-mcp-config.json",
      ],
      { cwd: `${ROOT}/members/${B}` },
    );
    expect(spawned.at(-1)).toEqual({
      command: "/usr/bin/sudo",
      args: [
        "-n",
        "/opt/rift/bin/rift-userctl",
        "run",
        A,
        "members",
        B,
        "--grant",
        "/tmp/rift-args/rift-claude-args-Ab12Cd",
        "--",
        "claude",
        "--print",
        "--settings",
        "/tmp/rift-args/rift-claude-args-Ab12Cd/1-settings.json",
        "--mcp-config",
        "/tmp/rift-args/rift-claude-args-Ab12Cd/0-mcp-config.json",
      ],
      cwd: `${ROOT}/members/${B}`,
    });
  });

  it("runs sign-in and status with no turn folder, and group turns in the group's", () => {
    iso.runtime(A)?.spawn?.("/opt/rift/cli/bin/codex", ["app-server"], {});
    expect(spawned.at(-1)?.args.slice(2, 8)).toEqual(["run", A, "none", "-", "--", "codex"]);
    iso.runtime(B)?.spawn?.("codex", ["app-server"], { cwd: `${ROOT}/groups/${G}` });
    expect(spawned.at(-1)?.args.slice(2, 6)).toEqual(["run", B, "groups", G]);
  });

  it("refuses other programs, other folders and ids that aren't member ids", () => {
    const rt = iso.runtime(A);
    expect(() => rt?.spawn?.("bash", ["-c", "id"], {})).toThrow(/unknown CLI/);
    expect(() => rt?.spawn?.("claude", [], { cwd: `${ROOT}/accounts/${B}` })).toThrow(/folder/);
    expect(() => rt?.spawn?.("claude", [], { cwd: "/etc" })).toThrow(/folder/);
    expect(() => iso.runtime("../../etc")).toThrow(/member id/);
    expect(() => iso.account("x; rm -rf /")).toThrow(/member id/);
  });

  it("asks the helper once per user and folder, again after a failure or a removal", async () => {
    helperCalls.length = 0;
    await iso.account(A);
    await iso.account(A);
    await iso.folder(`${ROOT}/members/${A}`);
    await iso.folder(`${ROOT}/groups/${G}`);
    expect(helperCalls).toEqual([
      ["ensure-account", A],
      ["ensure-member", A],
      ["ensure-group", G],
    ]);
    failNext = true;
    await expect(iso.account(B)).rejects.toThrow(/helper failed/);
    await iso.account(B);
    await iso.removeMember(A);
    await iso.account(A);
    expect(helperCalls.slice(3)).toEqual([
      ["ensure-account", B],
      ["ensure-account", B],
      ["remove-member", A],
      ["ensure-account", A],
    ]);
    await expect(iso.folder(`${ROOT}/accounts/${A}`)).rejects.toThrow(/folder/);
  });
});

describe("box agent with separate users", () => {
  const root = mkdtempSync(join(tmpdir(), "box-users-"));
  const TOKEN = "test-only-box-agent-token-0123";
  const prepared: string[] = [];
  const isolation: Pick<Isolation, "mode" | "account" | "folder" | "inboxModes"> = {
    mode: "users",
    account: async (id) => void prepared.push(`account ${id}`),
    folder: async (f) => void prepared.push(`folder ${f.slice(root.length + 1)}`),
    inboxModes: { dir: 0o750, file: 0o640 },
  };
  // A driver whose turns end only when released, to see which turns run at the same time.
  const log: string[] = [];
  const releases = new Map<string, () => void>();
  const driver = (provider: "claude" | "codex"): AgentDriver => ({
    provider,
    health: async () => ({ ok: false, pinnedVersion: "x", error: "n/a" }),
    authStart: async () => ({ url: "https://claude.ai/oauth/authorize?x=1" }),
    authCode: async () => undefined,
    authStatus: async () => ({ signedIn: true }),
    rateLimits: async () => undefined,
    async *turn(req: TurnRequest): AsyncIterable<DriverEvent> {
      log.push(`start ${provider}`);
      await new Promise<void>((r) => releases.set(provider, r));
      log.push(`end ${provider}`);
      yield {
        type: "result",
        turnId: req.turnId,
        subtype: "success",
        isError: false,
        text: "ok",
      } as DriverEvent;
    },
    cancel: async () => undefined,
    close: async () => undefined,
  });
  const drivers = { claude: driver("claude"), codex: driver("codex") };
  const server = createBoxAgent({
    token: TOKEN,
    workspaceRoot: root,
    drivers: () => drivers,
    isolation,
  });
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const call = (path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const turn = (provider: string, over: Record<string, unknown> = {}) => ({
    provider,
    account: A,
    turnId: crypto.randomUUID(),
    prompt: "hello",
    mode: "queue",
    cwd: `${root}/members/${B}`,
    mcp: { url: "http://127.0.0.1:4700/mcp", turnToken: "x".repeat(40) },
    allowedTools: [],
    maxTurns: 8,
    wallClockMs: 60_000,
    ...over,
  });
  it("needs the sign-in's owner on every sign-in and turn call", async () => {
    expect((await call("/auth/status?provider=claude")).status).toBe(404);
    expect((await call("/auth/start", { provider: "claude" })).status).toBe(404);
    expect((await call("/turn", turn("claude", { account: undefined }))).status).toBe(404);
  });

  it("creates the owner's user before the sign-in runs, and the folder before a turn", async () => {
    prepared.length = 0;
    expect((await call(`/auth/status?provider=claude&account=${A}`)).status).toBe(200);
    expect((await call("/auth/start", { provider: "codex", account: B })).status).toBe(200);
    expect(prepared).toEqual([`account ${A}`, `account ${B}`]);
  });

  it("runs the CLI in the turn folder itself, never below it", async () => {
    const res = await call("/turn", turn("claude", { cwd: `${root}/members/${B}/inbox` }));
    expect(res.status).toBe(400);
  });

  it("runs one provider at a time on one sign-in (/proc/<pid>/environ)", async () => {
    prepared.length = 0;
    log.length = 0;
    const first = call("/turn", turn("claude"));
    await until(() => releases.has("claude"));
    const second = call("/turn", turn("codex", { cwd: `${root}/members/${A}` }));
    await new Promise((r) => setTimeout(r, 50));
    expect(log).toEqual(["start claude"]); // Codex on A's sign-in waits
    releases.get("claude")?.();
    releases.delete("claude");
    await (await first).text();
    await until(() => releases.has("codex"));
    releases.get("codex")?.();
    await (await second).text();
    expect(log).toEqual(["start claude", "end claude", "start codex", "end codex"]);
    expect(prepared).toEqual([
      `account ${A}`,
      `folder members/${B}`,
      `account ${A}`,
      `folder members/${A}`,
    ]);
  });
});

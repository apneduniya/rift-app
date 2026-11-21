import type { ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import type { AgentDriver, DriverEvent, TurnRequest } from "@rift/agent-driver";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Isolation,
  defaultReviewRoot,
  isolationMode,
  isolationOff,
  isolationUsers,
  type PlanStatus,
  REVIEW_ROOT,
  scopeOf,
  writableAncestor,
} from "./isolation.js";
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

describe("review folders' parents (ADR-0036, review bot on #101)", () => {
  // The test's own base (0700): parents are checked up to it, wherever the checkout is (local CI
  // checks out under /tmp).
  const base = mkdtempSync(join(tmpdir(), "box-review-"));
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const workspace = join(base, "workspace");

  it("with isolation off, review folders go in the agent's state folder, outside the workspace", async () => {
    const root = defaultReviewRoot({ XDG_STATE_HOME: join(base, "state") });
    expect(root).toBe(join(base, "state", "rift-review"));
    expect(defaultReviewRoot({})).toBe(join(homedir(), ".local", "state", "rift-review"));
    const off = isolationOff(workspace, { root, trustedUpTo: base });
    const review = await off.reviewFolder(join(workspace, "members", A));
    expect(review.dir.startsWith(`${root}/`)).toBe(true);
    expect(statSync(review.dir).mode & 0o777).toBe(0o555);
    expect(await writableAncestor(review.dir, { trustedUpTo: base })).toBeNull();
    // A CLAUDE.md planted in the workspace or a member's folder is no parent of it (/tmp: below).
    for (const planted of [workspace, join(workspace, "members", A)])
      expect(review.dir.startsWith(`${planted}/`)).toBe(false);
    await review.done();
    expect(existsSync(review.dir)).toBe(false);
    const inside = isolationOff(workspace, { root: join(workspace, ".review"), trustedUpTo: base });
    await expect(inside.reviewFolder(workspace)).rejects.toThrow(/workspace/);
  });

  it("refuses a review root under a folder anyone can write (as /tmp is), naming that folder", async () => {
    const open = join(base, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const root = join(open, "rift-review");
    expect(await writableAncestor(join(open), { trustedUpTo: base })).toBe(open);
    const off = isolationOff(workspace, { root, trustedUpTo: base });
    await expect(off.reviewFolder(join(workspace, "members", A))).rejects.toThrow(/parents/);
    expect(await writableAncestor(root, { trustedUpTo: base })).toBe(open);
    expect(REVIEW_ROOT.startsWith("/tmp")).toBe(false);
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
  let planOut = "fresh\n";
  const iso = isolationUsers({
    root: ROOT,
    reviewRoot: mkdtempSync(join(tmpdir(), "rift-review-root-")),
    exec: async (args) => {
      helperCalls.push([...args]);
      if (failNext) {
        failNext = false;
        throw new Error("helper failed");
      }
      if (args[0] === "read-document") return "Term fees 420\n";
      return args[0] === "plan-status" ? planOut : "";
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

  it("runs a review as the folder's user in an empty folder only the agent can write (ADR-0036)", async () => {
    const review = await iso.reviewFolder(`${ROOT}/members/${B}`);
    expect(readdirSync(review.dir)).toEqual([]);
    expect(statSync(review.dir).mode & 0o777).toBe(0o755);
    iso.runtime(A)?.spawn?.("claude", ["--print"], { cwd: review.dir });
    expect(spawned.at(-1)?.args.slice(2, 10)).toEqual([
      "run",
      A,
      "members",
      B,
      "--cwd",
      review.dir,
      "--",
      "claude",
    ]);
    await review.done();
    expect(existsSync(review.dir)).toBe(false);
    // Once done, the folder is no longer a place a CLI may run.
    expect(() => iso.runtime(A)?.spawn?.("claude", [], { cwd: review.dir })).toThrow(/folder/);
    await expect(iso.reviewFolder(`${ROOT}/accounts/${B}`)).rejects.toThrow(/folder/);
  });

  it("refuses other programs, other folders and ids that aren't member ids", () => {
    const rt = iso.runtime(A);
    expect(() => rt?.spawn?.("bash", ["-c", "id"], {})).toThrow(/unknown CLI/);
    expect(() => rt?.spawn?.("claude", [], { cwd: `${ROOT}/accounts/${B}` })).toThrow(/folder/);
    expect(() => rt?.spawn?.("claude", [], { cwd: "/etc" })).toThrow(/folder/);
    expect(() => iso.runtime("../../etc")).toThrow(/member id/);
    expect(() => iso.account("x; rm -rf /")).toThrow(/member id/);
  });

  it("reads documents through the helper as the folder's own user, only from that folder's inbox", async () => {
    const id = "0199f0a1-0000-7000-8000-000000000101";
    helperCalls.length = 0;
    expect(await iso.documentText(`${ROOT}/members/${B}/inbox/${id}.pdf`)).toBe("Term fees 420\n");
    expect(await iso.documentText(`${ROOT}/groups/${G}/inbox/${id}.docx.md`)).toBe(
      "Term fees 420\n",
    );
    expect(await iso.documentText(`${ROOT}/members/${B}/inbox/${id}-2.csv`)).toBe(
      "Term fees 420\n",
    );
    expect(helperCalls).toEqual([
      ["read-document", "members", B, `${id}.pdf`],
      ["read-document", "groups", G, `${id}.docx.md`],
      ["read-document", "members", B, `${id}-2.csv`],
    ]);
    for (const bad of [
      `${ROOT}/members/${B}/${id}.pdf`,
      `${ROOT}/members/${B}/inbox/../../${A}/inbox/${id}.pdf`,
      `${ROOT}/accounts/${B}/inbox/${id}.pdf`,
      `${ROOT}/members/${B}/inbox/notes.pdf`,
      `${ROOT}/members/${B}/inbox/${id}.jpg`,
      `${ROOT}/members/${B}/inbox/${id}.docx`,
      `/etc/inbox/${id}.md`,
    ])
      expect(await iso.documentText(bad)).toBeNull();
    expect(helperCalls).toHaveLength(3);
    failNext = true;
    expect(await iso.documentText(`${ROOT}/members/${B}/inbox/${id}.md`)).toBeNull();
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

  it("checks a shared plan's token through the helper, never for the member's own plan", async () => {
    helperCalls.length = 0;
    expect(await iso.planStatus(A, `${ROOT}/members/${A}`, "claude")).toBe("own");
    expect(helperCalls).toEqual([]);
    expect(await iso.planStatus(A, `${ROOT}/members/${B}`, "codex")).toBe("fresh");
    planOut = "stale\n";
    expect(await iso.planStatus(A, `${ROOT}/groups/${G}`, "claude")).toBe("stale");
    expect(helperCalls).toEqual([
      ["plan-status", A, "codex"],
      ["plan-status", A, "claude"],
    ]);
    planOut = "token-like-output";
    await expect(iso.planStatus(A, `${ROOT}/members/${B}`, "claude")).rejects.toThrow(/status/);
    await expect(iso.planStatus(A, `${ROOT}/accounts/${B}`, "claude")).rejects.toThrow(/folder/);
    await expect(iso.planStatus("../x", `${ROOT}/members/${B}`, "claude")).rejects.toThrow(/id/);
  });
});

describe("box agent with separate users", () => {
  const root = mkdtempSync(join(tmpdir(), "box-users-"));
  const TOKEN = "test-only-box-agent-token-0123";
  const prepared: string[] = [];
  // Shared-plan token states the fake helper reports, in order; then `fresh`.
  const planStates: PlanStatus[] = [];
  // How long the helper takes to set a folder up.
  let folderDelay = 0;
  // How long the helper takes to check a shared plan's sign-in.
  let planDelay = 0;
  // The review root is missing (a box whose helper hasn't made it).
  let reviewBroken = false;
  // How long a review's CLI lingers after its answer, and the answer it gives.
  let linger = 0;
  let lingerAnswer: { ok: false; code: "timeout" } | undefined;
  const reviewed: string[] = [];
  const isolation: Pick<
    Isolation,
    | "mode"
    | "account"
    | "folder"
    | "planStatus"
    | "inboxModes"
    | "inboxSaved"
    | "reviewFolder"
    | "documentText"
  > = {
    mode: "users",
    documentText: async () => null,
    account: async (id) => void prepared.push(`account ${id}`),
    folder: async (f) => {
      await new Promise((r) => setTimeout(r, folderDelay));
      prepared.push(`folder ${f.slice(root.length + 1)}`);
    },
    inboxSaved: async (f) => void prepared.push(`saved ${f.slice(root.length + 1)}`),
    planStatus: async (owner, folder, cli) => {
      await new Promise((r) => setTimeout(r, cli === "claude" ? planDelay : 0));
      return folder.endsWith(`/members/${owner}`) ? "own" : (planStates.shift() ?? "fresh");
    },
    inboxModes: { dir: 0o750, file: 0o640 },
    reviewFolder: async (f) => {
      if (reviewBroken) throw new Error("no review root");
      return { dir: `/review-for/${basename(f)}`, done: async () => undefined };
    },
  };
  let refreshed = 0;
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
    refreshSignIn: async () => void refreshed++,
    oneShot: async (req) => {
      reviewed.push(provider);
      // The CLI answers, then lingers `linger` ms before its process is gone.
      setTimeout(() => req.onExited?.(), linger);
      return lingerAnswer ?? { ok: true, text: `${provider}:${req.model}:${req.cwd}` };
    },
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

  it("has the helper set the folder up again after a file lands in its inbox", async () => {
    prepared.length = 0;
    const res = await fetch(
      `${base}/media/upload?folder=members/${B}&name=${crypto.randomUUID()}.png`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/octet-stream" },
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]),
      },
    );
    expect(res.status).toBe(200);
    expect(prepared).toEqual([`folder members/${B}`, `saved members/${B}`]);
  });

  it("runs the CLI in the turn folder itself, never below it", async () => {
    const res = await call("/turn", turn("claude", { cwd: `${root}/members/${B}/inbox` }));
    expect(res.status).toBe(400);
  });

  it("runs one driver at a time as one folder's user (/proc/<pid>/environ)", async () => {
    prepared.length = 0;
    log.length = 0;
    const first = call("/turn", turn("claude"));
    await until(() => releases.has("claude"));
    const second = call("/turn", turn("codex"));
    await new Promise((r) => setTimeout(r, 50));
    expect(log).toEqual(["start claude"]); // Codex in B's folder waits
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
      `folder members/${B}`,
    ]);
  });

  it("refreshes a shared plan's stale token through the owner's CLI before the turn", async () => {
    log.length = 0;
    refreshed = 0;
    planStates.push("stale", "fresh");
    const res = call("/turn", turn("claude"));
    await until(() => releases.has("claude"));
    releases.get("claude")?.();
    releases.delete("claude");
    expect(await (await res).text()).toContain('"result"');
    expect(refreshed).toBe(1);
  });

  it("ends a shared-plan turn with auth_required when the owner is signed out", async () => {
    log.length = 0;
    refreshed = 0;
    planStates.push("missing");
    const lines = (await (await call("/turn", turn("codex"))).text()).trim().split("\n");
    expect(lines.map((l) => (JSON.parse(l) as { type: string }).type)).toEqual([
      "auth_required",
      "error",
    ]);
    expect(log).toEqual([]);
    expect(refreshed).toBe(0);
    planStates.push("stale", "stale");
    const again = await (await call("/turn", turn("claude"))).text();
    expect(again).toContain('"code":"auth_required"');
    expect(refreshed).toBe(1);
  });

  const review = (provider: string, over: Record<string, unknown> = {}) => ({
    provider,
    account: A,
    cwd: `${root}/members/${B}`,
    system: "Sys.",
    prompt: "Step.",
    timeoutMs: 8_000,
    ...over,
  });
  const held = async (provider: "claude" | "codex") => {
    releases.delete(provider);
    const res = call("/turn", turn(provider));
    await until(() => releases.has(provider));
    return async () => {
      releases.get(provider)?.();
      releases.delete(provider);
      await (await res).text();
    };
  };

  it("reviews beside a running turn on the same plan, never waiting on another driver's", async () => {
    log.length = 0;
    let finish = await held("claude");
    const ok = await call("/review", review("claude"));
    expect(await ok.json()).toEqual({ ok: true, text: `claude:haiku:/review-for/${B}` });
    expect(log).toEqual(["start claude"]); // the turn is still running
    await finish();
    finish = await held("codex");
    const busy = await call("/review", review("claude"));
    expect(await busy.json()).toEqual({ ok: false, code: "busy" });
    await finish();
  });

  it("never refreshes: a stale or missing shared sign-in asks at once; fresh and own run", async () => {
    refreshed = 0;
    reviewed.length = 0;
    for (const state of ["stale", "missing"] as const) {
      planStates.push(state);
      const res = await call("/review", review("claude"));
      expect(await res.json()).toEqual({ ok: false, code: "auth_required" });
    }
    expect(refreshed).toBe(0);
    expect(reviewed).toEqual([]);
    planStates.push("fresh");
    expect(await (await call("/review", review("claude"))).json()).toMatchObject({ ok: true });
    const mine = review("claude", { account: B }); // B's own plan in B's folder
    expect(await (await call("/review", mine)).json()).toMatchObject({ ok: true });
    expect(reviewed).toEqual(["claude", "claude"]);
  });

  it("answers timeout by its budget when setup is slow, runs nothing late, and frees the folder", async () => {
    reviewed.length = 0;
    folderDelay = 1_900;
    const started = Date.now();
    const res = await call("/review", review("claude", { timeoutMs: 1_500 }));
    expect(await res.json()).toEqual({ ok: false, code: "timeout" });
    expect(Date.now() - started).toBeLessThan(1_850);
    await new Promise((r) => setTimeout(r, 600)); // the slow setup finishes after the answer
    folderDelay = 0;
    expect(reviewed).toEqual([]);
    // Nothing holds B's folder: another driver's turn starts there at once.
    log.length = 0;
    const finish = await held("codex");
    expect(log).toEqual(["start codex"]);
    await finish();
  });

  it("a slow plan check answers timeout by its budget and never takes the folder's slot", async () => {
    reviewed.length = 0;
    planDelay = 1_900;
    const started = Date.now();
    const pending = call("/review", review("claude", { timeoutMs: 1_500 }));
    await new Promise((r) => setTimeout(r, 100)); // the review is now in its plan check
    // Meanwhile another driver's turn starts in B's folder at once: the review holds no slot.
    log.length = 0;
    planDelay = 0;
    const asked = Date.now();
    const finish = await held("codex");
    expect(log).toEqual(["start codex"]);
    expect(Date.now() - asked).toBeLessThan(300); // not after the plan check
    expect(Date.now() - started).toBeLessThan(500); // before the review even answers
    expect(await (await pending).json()).toEqual({ ok: false, code: "timeout" });
    expect(Date.now() - started).toBeLessThan(1_850);
    await finish();
    await new Promise((r) => setTimeout(r, 600)); // the slow check finishes after the answer
    expect(reviewed).toEqual([]);
  });

  for (const [what, answer] of [
    ["its answer", undefined],
    ["a timeout", { ok: false, code: "timeout" } as const],
  ] as const)
    it(`after ${what}, keeps the folder until the review's CLI is gone; answers at once`, async () => {
      releases.delete("codex");
      linger = 600;
      lingerAnswer = answer;
      const started = Date.now();
      const res = await call("/review", review("claude"));
      expect(await res.json()).toMatchObject(answer ?? { ok: true });
      expect(Date.now() - started).toBeLessThan(300); // the answer isn't held back
      // Another driver's turn in B's folder (A's shared plan) waits for the CLI to exit...
      log.length = 0;
      const turnRes = call("/turn", turn("codex"));
      await new Promise((r) => setTimeout(r, 200));
      expect(log).toEqual([]);
      // ...and starts once it has: the slot is always freed.
      await until(() => releases.has("codex"));
      expect(log).toEqual(["start codex"]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(550);
      releases.get("codex")?.();
      releases.delete("codex");
      await (await turnRes).text();
      linger = 0;
      lingerAnswer = undefined;
    });

  it("answers failed, not a server error, when the review folder can't be made", async () => {
    reviewed.length = 0;
    reviewBroken = true;
    const res = await call("/review", review("claude"));
    reviewBroken = false;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, code: "failed" });
    expect(reviewed).toEqual([]);
  });

  it("checks the folder and the account", async () => {
    const below = await call("/review", review("claude", { cwd: `${root}/members/${B}/inbox` }));
    expect(below.status).toBe(400);
    expect((await call("/review", review("claude", { account: undefined }))).status).toBe(404);
  });
});

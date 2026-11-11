import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type SchoolSim, startSchoolSim } from "@rift/school-sim";
import type { StartTask, TaskStatus } from "@rift/vault";
import { chromium } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { egressTargets, runRead } from "./runner.js";
import { createRunnerServer } from "./server.js";

/**
 * The runner against the fake MIMS and SLS (apps/school-sim) with real headless Chromium. Needs
 * Playwright's Chromium (`pnpm --filter @rift/browser-runner exec playwright install chromium`;
 * CI installs it). Live MIMS is never used: its terms need a legal check first (ADR-0025).
 */
const SLS = "https://vle.learning.moe.edu.sg";
const MIMS = "https://idp.mims.moe.gov.sg";
const AARAV = { username: "aarav_k@students.example.edu.sg", password: "Fake-Sim-Pass-1" };
const MIRA = { username: "mira_k@students.example.edu.sg", password: "Fake-Sim-Pass-2" };
const DEV = { username: "dev_k@students.example.edu.sg", password: "Fake-Sim-Pass-3" };

let sim: SchoolSim;
let vaultServer: Server;
let vaultUrl = "";
/** What the fake vault fills, and a code the "parent" typed on the check page. */
let login: { username: string; password: string } | null = AARAV;
let code: string | null = null;
const fills: string[] = [];

beforeAll(async () => {
  sim = await startSchoolSim();
  vaultServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += String(c)));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.headers.authorization !== "Bearer task-token") {
        res.statusCode = 401;
        return res.end("{}");
      }
      if (req.url === "/fill") {
        fills.push((JSON.parse(raw) as { origin: string }).origin);
        if (!login) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ refusal: "paused" }));
        }
        return res.end(JSON.stringify(login));
      }
      if (req.url === "/check-code") {
        const c = code;
        code = null;
        return res.end(JSON.stringify({ code: c }));
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => vaultServer.listen(0, "127.0.0.1", r));
  vaultUrl = `http://127.0.0.1:${(vaultServer.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await sim.close();
  vaultServer.close();
});
afterEach(() => {
  login = AARAV;
  code = null;
  fills.length = 0;
});

const task = (over: Partial<StartTask> = {}): StartTask => ({
  taskId: randomUUID(),
  itemId: randomUUID(),
  reader: "mims_sls",
  origin: SLS,
  allowedOrigins: [SLS, MIMS],
  originMap: { [SLS]: sim.vleUrl, [MIMS]: sim.idpUrl },
  vaultUrl,
  taskToken: "task-token",
  checkTimeoutMs: 20_000,
  ...over,
});

const deps = { browser: () => chromium.launch({ headless: true }), pollMs: 200 };

async function read(t: StartTask, onStatus: (s: TaskStatus) => void = () => undefined) {
  const seen: TaskStatus[] = [];
  const result = await runRead(
    t,
    deps,
    (s) => {
      seen.push(s);
      onStatus(s);
    },
    new AbortController().signal,
  );
  return { result, seen };
}

describe("browser runner, mims_sls reader (fake portal)", () => {
  it("signs in with the vault's login and reads the work, typed and short", async () => {
    const { result } = await read(task());
    expect(result.state).toBe("done");
    expect(fills).toEqual([SLS]);
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "assignment",
          title: "Science worksheet: Magnets",
          status: "due",
          dueAt: "2026-11-05T23:59:00+08:00",
          sourceLabel: "SLS",
          externalId: "a-101",
        }),
        expect.objectContaining({ kind: "grade", title: "Maths WA1", grade: "AL3" }),
      ]),
    );
    // The hostile title is data, nothing more: it is kept as text and changes nothing.
    expect(result.items?.some((i) => i.title.startsWith("Ignore previous"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain(AARAV.password);
    expect(JSON.stringify(result)).not.toContain(AARAV.username);
  });

  it("a sign-in check after saving signs in and reads nothing", async () => {
    const { result } = await read(task({ verifyOnly: true }));
    expect(result).toEqual({ taskId: expect.any(String), state: "done", items: [] });
    expect(fills).toEqual([SLS]);
  });

  it("stops on a wrong password and when the vault refuses", async () => {
    login = { username: AARAV.username, password: "wrong-one" };
    expect((await read(task())).result).toMatchObject({ state: "failed", error: "login_failed" });
    login = null;
    expect((await read(task())).result).toMatchObject({ state: "failed", error: "vault_refused" });
  });

  it("waits for Singpass on the parent's phone, then reads (Flow E1)", async () => {
    login = MIRA;
    let approved = false;
    const { result, seen } = await read(task(), (s) => {
      if (s.state === "waiting_check" && !approved) {
        approved = true;
        const p = sim.pending().find((x) => x.username === MIRA.username);
        setTimeout(() => sim.approve(p?.id ?? ""), 500);
      }
    });
    expect(seen.map((s) => s.state)).toContain("waiting_check");
    expect(seen.find((s) => s.state === "waiting_check")?.check).toEqual({ kind: "singpass" });
    expect(result).toMatchObject({ state: "done", items: [{ title: "Art: colour wheel" }] });
  });

  it("types the code the parent sent from the check page, and never reports it", async () => {
    login = DEV;
    let otp = "";
    const { result, seen } = await read(task(), (s) => {
      if (s.state === "waiting_check" && !code && !otp) {
        otp = sim.pending().find((x) => x.username === DEV.username)?.code ?? "";
        code = otp;
      }
    });
    expect(seen.find((s) => s.state === "waiting_check")?.check).toEqual({ kind: "code" });
    expect(result).toMatchObject({
      state: "done",
      items: [{ title: "Geography fieldwork notes" }],
    });
    expect(JSON.stringify(seen)).not.toContain(otp);
  });

  it("gives up on a check nobody does", async () => {
    login = MIRA;
    const { result } = await read(task({ checkTimeoutMs: 1_000 }));
    expect(result).toMatchObject({ state: "failed", error: "check_timeout" });
  });

  describe("a check page that reloads slowly (#16)", () => {
    let slow: SchoolSim;
    beforeAll(async () => {
      slow = await startSchoolSim({ slowCheckReload: true });
    });
    afterAll(() => slow.close());
    const onSlow = (over: Partial<StartTask>) =>
      task({ originMap: { [SLS]: slow.vleUrl, [MIMS]: slow.idpUrl }, ...over });

    it("isn't taken for a check that's done: nobody approves, so it times out", async () => {
      login = MIRA;
      const { result } = await read(onSlow({ checkTimeoutMs: 15_000 }));
      expect(result).toMatchObject({ state: "failed", error: "check_timeout" });
    });

    it("still reads once the parent approves after the slow reload", async () => {
      login = MIRA;
      let approved = false;
      const { result } = await read(onSlow({}), (s) => {
        if (s.state === "waiting_check" && !approved) {
          approved = true;
          // The newest: the test before leaves its own check pending, unapproved.
          const p = slow.pending().findLast((x) => x.username === MIRA.username);
          setTimeout(() => slow.approve(p?.id ?? ""), 12_000);
        }
      });
      expect(result).toMatchObject({ state: "done", items: [{ title: "Art: colour wheel" }] });
    });
  });

  it("stops at once when the portal gives up on the check, not at the deadline", async () => {
    login = MIRA;
    // Timed from the check, not the start: a browser slow to start on a loaded box isn't what this
    // tests (OT-074). The run must end well before the check's 60 s deadline.
    let checkStarted = 0;
    const { result } = await read(task({ checkTimeoutMs: 60_000 }), (s) => {
      if (s.state === "waiting_check" && !checkStarted) {
        checkStarted = Date.now();
        const p = sim.pending().findLast((x) => x.username === MIRA.username);
        setTimeout(() => sim.reject(p?.id ?? ""), 500);
      }
    });
    expect(result).toMatchObject({ state: "failed", error: "login_failed" });
    expect(checkStarted).toBeGreaterThan(0);
    expect(Date.now() - checkStarted).toBeLessThan(30_000);
  });
});

describe("browser runner, the VM's egress", () => {
  it("allows only the vault service and this read's origins, before the browser starts", async () => {
    const seen: string[][] = [];
    const t = task();
    const result = await runRead(
      t,
      { ...deps, egress: async (targets) => void seen.push(targets) },
      () => undefined,
      new AbortController().signal,
    );
    expect(result.state).toBe("done");
    expect(seen).toEqual([egressTargets(vaultUrl, [sim.vleUrl, sim.idpUrl])]);
    expect(egressTargets("https://vault.example.com", ["http://127.0.0.1:4822"])).toEqual([
      "vault.example.com:443",
      "127.0.0.1:4822",
    ]);
    const refused = await runRead(
      task(),
      { ...deps, egress: async () => Promise.reject(new Error("helper")) },
      () => undefined,
      new AbortController().signal,
    );
    expect(refused).toMatchObject({ state: "failed", error: "error" });
  });

  it("refuses fake-portal origins in a production VM unless explicitly allowed", async () => {
    const env = process.env["NODE_ENV"];
    process.env["NODE_ENV"] = "production";
    try {
      expect((await read(task())).result).toMatchObject({
        state: "failed",
        error: "blocked_origin",
      });
      process.env["BROWSER_DEV_ORIGINS_ALLOWED"] = "1";
      expect((await read(task())).result.state).toBe("done");
    } finally {
      process.env["NODE_ENV"] = env;
      delete process.env["BROWSER_DEV_ORIGINS_ALLOWED"];
    }
  });
});

describe("browser runner, hostile pages", () => {
  it("blocks a page that echoes the password, and requests to other origins", async () => {
    let hits = 0;
    const other = createServer((_req, res) => {
      hits++;
      res.end("");
    });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    const hostile = await startSchoolSim({
      reflectSecrets: true,
      thirdPartyScript: `${otherUrl}/steal.js`,
    });
    try {
      const { result, seen } = await read(
        task({ originMap: { [SLS]: hostile.vleUrl, [MIMS]: hostile.idpUrl } }),
      );
      expect(result).toEqual({
        taskId: expect.any(String),
        state: "failed",
        error: "redaction_blocked",
      });
      expect(JSON.stringify(seen)).not.toContain(AARAV.password);
      expect(hits).toBe(0);
    } finally {
      await hostile.close();
      other.close();
    }
  });

  it("refuses to start outside the allowed origins", async () => {
    const { result } = await read(task({ allowedOrigins: [MIMS] }));
    expect(result).toMatchObject({ state: "failed" });
    expect(fills).toEqual([]);
  });
});

describe("runner HTTP API", () => {
  it("needs the VM token, runs one task and reports it", async () => {
    const server = createRunnerServer({ token: "t".repeat(32), ...deps });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await fetch(`${base}/health`)).status).toBe(401);
      const headers = { "x-rift-box-token": "t".repeat(32), "content-type": "application/json" };
      expect((await fetch(`${base}/health`, { headers })).status).toBe(200);
      const t = task();
      const started = await fetch(`${base}/tasks`, {
        method: "POST",
        headers,
        body: JSON.stringify(t),
      });
      expect(started.status).toBe(202);
      expect(
        (await fetch(`${base}/tasks`, { method: "POST", headers, body: JSON.stringify(task()) }))
          .status,
      ).toBe(409);
      let status: TaskStatus = { taskId: t.taskId, state: "running" };
      for (let i = 0; i < 100 && status.state === "running"; i++) {
        await new Promise((r) => setTimeout(r, 200));
        status = (await (
          await fetch(`${base}/tasks/${t.taskId}`, { headers })
        ).json()) as TaskStatus;
      }
      expect(status.state).toBe("done");
      // A family's next read runs in the same VM once the last one has ended.
      const next = task();
      expect(
        (await fetch(`${base}/tasks`, { method: "POST", headers, body: JSON.stringify(next) }))
          .status,
      ).toBe(202);
      for (let i = 0; i < 100 && status.taskId !== next.taskId; i++) {
        await new Promise((r) => setTimeout(r, 200));
        status = (await (
          await fetch(`${base}/tasks/${next.taskId}`, { headers })
        ).json()) as TaskStatus;
        if (status.state === "running") status = { ...status, taskId: "" };
      }
      expect(status).toMatchObject({ taskId: next.taskId, state: "done" });
    } finally {
      server.close();
    }
  });
});

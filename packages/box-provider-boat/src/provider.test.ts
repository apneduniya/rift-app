import { boxHeaders, boxHealthy, BoxUnavailable } from "@rift/box-manager";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INSTALL_AGENT_SH } from "./install-agent.js";
import { INSTALL_UNITS_SH } from "./install-units.js";
import { BoatBoxProvider, type BoatBoxProviderOptions } from "./provider.js";

/** Fake Boat API: answers by "METHOD path" with canned responses; records every request. */
function fakeBoat(routes: Record<string, Array<[number, unknown]>>) {
  const calls: Array<{ method: string; path: string; headers: Headers; body: unknown }> = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace("/api/v1", "");
    calls.push({
      method,
      path,
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    // The "is an agent install pending?" check every household wake ends with (ADR-0037) has its
    // own answers, "PENDING", defaulting to none, so command sequences don't have to script it.
    const command = (init?.body ? (JSON.parse(String(init.body)) as { command?: string }) : {})
      .command;
    const key =
      command === "test -f /opt/rift/box/VERSION.pending" ? "PENDING" : `${method} ${path}`;
    const queue = routes[key] ?? (key === "PENDING" ? [[200, MISSING]] : undefined);
    const [status, body] = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? [
      404,
      { ok: false, code: "not_found" },
    ];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { f, calls };
}

const ID = "bx_23456789";
const sandbox = (state: string) => ({ ok: true, sandbox: { id: ID, state } });
const TOKEN = "t".repeat(43);
const DONE = { ok: true, exitCode: 0, timedOut: false };
const MISSING = { ok: true, exitCode: 1, timedOut: false };
/** The one command a resume runs to see the template's system files are all there (OT-056). */
/** An installer uploaded under its own random /tmp name (review bot on #115). */
const STAGED = (kind: "agent" | "units") =>
  expect.stringMatching(new RegExp(`^/tmp/rift-install-${kind}-[0-9a-f]{12}\\.sh$`));
/** The shell that copies a staged installer into root's own directory, checked first. */
const stage = (tmp: string, kind: "agent" | "units") =>
  `{ test -O ${tmp} && test ! -L ${tmp} && sudo install -D -o root -g root -m 700 ${tmp} /var/lib/rift-scripts/install-${kind}.sh && rm -f ${tmp}; }`;
const PENDING_CHECK = "test -f /opt/rift/box/VERSION.pending";
const SYSTEM_FILES_CHECK =
  "test -f /etc/systemd/system/rift-box.service && test -f /etc/systemd/system/rift-firewall.service && test -f /etc/rift/userctl.conf && test -f /etc/codex/config.toml && test -f /etc/claude-code/managed-settings.json && test -f /etc/rift/units-installed && test -s /etc/rift/egress-hosts && sudo -n test -f /etc/sudoers.d/rift-userctl";
/** The agent's tree is whole (an interrupted update is recovered). */
const AGENT_INTACT =
  "{ [ -d /opt/rift/box ] && { [ ! -f /opt/rift/box/.unproven ] || [ -f /opt/rift/box/VERSION.pending ]; }; }";
const SYSTEM_CHECK = `${SYSTEM_FILES_CHECK} && ${AGENT_INTACT}`;

function provider(
  routes: Record<string, Array<[number, unknown]>>,
  over: Partial<BoatBoxProviderOptions> = {},
) {
  // A resume checks the agent's token is there (OT-055): present unless a test says otherwise.
  const boat = fakeBoat({ [`POST /sandboxes/${ID}/commands`]: [[200, DONE]], ...routes });
  const p = new BoatBoxProvider({
    apiKey: "boat_test_not_real",
    template: "rift-box-v1",
    householdSystem: true,
    fetch: boat.f,
    sleep: async () => undefined,
    ...over,
  });
  return { p, calls: boat.calls };
}
const typed = (state: string, type: string) => ({ ok: true, sandbox: { id: ID, state, type } });
/** Each token install stages its own file (review bot on #111). */
/** The provider's "token in place and agent running" check. */
const HAS_TOKEN =
  'test -f /etc/rift/box.env && timeout 20 sh -c "until systemctl is-active --quiet rift-box.service; do sleep 1; done"';
const TOKEN_FILE = expect.stringMatching(/^\/tmp\/rift-box-token-[0-9a-f]{12}\.env$/);
/** The shell commands a provider ran in the box, in order. */
const commandsRun = (calls: Array<{ path: string; body: unknown }>) =>
  calls
    .filter((c) => c.path.endsWith("/commands"))
    .map((c) => (c.body as { command: string }).command);

describe("BoatBoxProvider (verified against boat.dev/openapi.yaml)", () => {
  it("creates from the template with no account secrets and monitoring off, idempotently", async () => {
    const { p, calls } = provider({
      "POST /sandboxes": [[202, sandbox("provisioning")]],
      [`GET /sandboxes/${ID}`]: [
        [200, sandbox("provisioning")],
        [200, sandbox("ready")],
      ],
      [`PUT /sandboxes/${ID}/files`]: [
        [409, { ok: false, code: "sandbox_starting" }],
        [200, { ok: true }],
      ],
      // System files there; no other creator's update; no token yet on a new box; the install runs.
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, DONE], // no other creator's update to wait out (review bot on #115)
        [200, MISSING],
        [200, DONE],
      ],
    });
    const box = {
      boxId: "01a12c9a-3c49-7125-be96-9a19350e3001",
      agentToken: TOKEN,
      size: "small" as const,
    };
    expect(await p.create(box)).toEqual({ externalId: ID });

    const create = calls.find((c) => c.method === "POST" && c.path === "/sandboxes");
    expect(create?.body).toEqual({
      from: "rift-box-v1",
      type: "small",
      ttlSeconds: 1800,
      noEnv: true,
      monitoring: false,
    });
    expect(create?.headers.get("idempotency-key")).toBe(box.boxId);
    expect(create?.headers.get("authorization")).toBe("Bearer boat_test_not_real");
    // The token travels only in a file body, never in a command line.
    const file = calls.filter((c) => c.path.endsWith("/files")).at(-1);
    expect(file?.body).toEqual({
      path: TOKEN_FILE,
      content: `BOX_AGENT_TOKEN=${TOKEN}\n`,
      encoding: "utf8",
    });
    const cmd = calls.find((c) => c.path.endsWith("/commands"));
    expect(JSON.stringify(cmd?.body)).not.toContain(TOKEN);
  });

  it("puts back a system file an older template lacks when it creates a box (OT-059)", async () => {
    const { p, calls } = provider({
      "POST /sandboxes": [[202, sandbox("provisioning")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      // The template predates Claude Code's managed settings: the check fails, the installer runs,
      // then the token goes in (missing, then installed).
      [`POST /sandboxes/${ID}/commands`]: [
        [200, MISSING],
        [200, DONE],
        [200, DONE], // no other creator's update to wait out (review bot on #115)
        [200, MISSING],
        [200, DONE],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    expect(await p.create({ boxId: "b", agentToken: TOKEN, size: "small" })).toEqual({
      externalId: ID,
      systemRepaired: true,
    });
    const files = calls.filter((c) => c.path.endsWith("/files")).map((c) => c.body);
    expect(files.map((f) => (f as { path: string }).path)).toEqual([
      STAGED("units"),
      STAGED("agent"),
      TOKEN_FILE,
    ]);
  });

  it("a second create of the same new box leaves the first one's token alone (warm-up and Connect, review bot on #111)", async () => {
    const box = { boxId: "b", agentToken: TOKEN, size: "small" as const };
    // The other process already installed it: no file, no helper, no agent restart.
    const there = provider({
      "POST /sandboxes": [[202, sandbox("ready")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, DONE], // no other creator's update to wait out (review bot on #115)
        [200, DONE],
      ],
    });
    expect(await there.p.create(box)).toEqual({ externalId: ID });
    expect(there.calls.some((c) => c.path.endsWith("/files"))).toBe(false);
    // Both raced past the check: ours fails on the other's /tmp file, but the token is there.
    const raced = provider({
      "POST /sandboxes": [[202, sandbox("ready")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, DONE], // no other creator's update to wait out (review bot on #115)
        [200, MISSING],
        [200, MISSING],
        [200, DONE],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    expect(await raced.p.create(box)).toEqual({ externalId: ID });
    const helper = raced.calls.filter((c) => c.path.endsWith("/commands")).at(3);
    expect(JSON.stringify(helper?.body)).toContain("test -f /etc/rift/box.env &&");
    // Under the token lock, so two creators can't both pass the check and both restart the
    // agent; and each stages its own file (review bot on #111).
    expect(JSON.stringify(helper?.body)).toContain("flock /tmp/rift-token.lock sh -c");
    const staged = raced.calls
      .filter((c) => c.path.endsWith("/files"))
      .map((c) => (c.body as { path: string }).path);
    const again = provider({
      "POST /sandboxes": [[202, sandbox("ready")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, DONE], // no other creator's update to wait out (review bot on #115)
        [200, MISSING],
        [200, DONE],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    await again.p.create(box);
    const other = again.calls.find((c) => c.path.endsWith("/files"))?.body as { path: string };
    expect(staged).not.toContain(other.path);
  });

  it("a create with no bundle waits out another creator's agent update before its token step (review bot on #115)", async () => {
    const { p, calls } = provider({
      "POST /sandboxes": [[202, sandbox("ready")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
    });
    await p.create({ boxId: "b", agentToken: TOKEN, size: "small" });
    const run = commandsRun(calls);
    const wait = run.findIndex((c) => c.startsWith("sh -c 'i=0"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThan(run.indexOf(HAS_TOKEN));
  });

  it("a create whose own update failed still waits out another creator's (review bot on #115)", async () => {
    const VERSION = "a".repeat(64);
    const { p, calls } = provider(
      {
        "POST /sandboxes": [[202, sandbox("ready")]],
        [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
        // System files there; agent older; (our upload fails) our mark cleared; the wait; token.
        [`POST /sandboxes/${ID}/commands`]: [
          [200, DONE],
          [200, MISSING],
          [200, DONE],
          [200, DONE],
          [200, DONE],
        ],
        [`PUT /sandboxes/${ID}/files`]: [[500, { ok: false, code: "internal" }]],
      },
      { agentBundle: { data: Buffer.alloc(16, 1), version: VERSION } },
    );
    expect(await p.create({ boxId: "b", agentToken: TOKEN, size: "small" })).toMatchObject({
      agentUpdateFailed: { step: "upload" },
    });
    expect(commandsRun(calls).some((c) => c.startsWith("sh -c 'i=0"))).toBe(true);
    expect(INSTALL_AGENT_SH).toContain('if ! tar -xzf "$bundle" -C "$new"; then');
  });

  it("fails a create whose token helper wrote the file but left the agent down, so a retry runs it again (review bot on #111)", async () => {
    // The helper writes /etc/rift/box.env, then its restart fails or times out. The check after
    // the failure asks for a running agent too, so it fails and the create fails with it: no
    // externalId is saved, and the next try runs the helper again.
    const { p, calls } = provider({
      "POST /sandboxes": [[202, sandbox("ready")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, DONE], // no other creator's update to wait out (review bot on #115)
        [200, MISSING],
        [200, MISSING],
        [200, MISSING],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    await expect(p.create({ boxId: "b", agentToken: TOKEN, size: "small" })).rejects.toMatchObject({
      name: "BoxUnavailable",
      reason: "provider",
    });
    const cmds = calls.filter((c) => c.path.endsWith("/commands")).map((c) => c.body);
    expect(cmds.at(2)).toEqual({ command: HAS_TOKEN, timeoutSeconds: 30 });
    expect(cmds.at(4)).toEqual({ command: HAS_TOKEN, timeoutSeconds: 30 });
    // Inside the lock too: a file without a running agent doesn't count, so the helper runs.
    expect((cmds.at(3) as { command: string }).command).toContain(`${HAS_TOKEN} && rm -f`);
  });

  it("never runs the household check or installer on another template, such as a browser VM", async () => {
    const h = { boxId: "b", externalId: ID };
    const { p, calls } = provider(
      {
        "POST /sandboxes": [[202, sandbox("provisioning")]],
        [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
        [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
        [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
      },
      { householdSystem: false },
    );
    expect(await p.create({ boxId: "b", agentToken: TOKEN, size: "small" })).toEqual({
      externalId: ID,
    });
    expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({});
    const sent = JSON.stringify(calls.map((c) => c.body));
    expect(sent).not.toContain("rift-install-units");
    expect(sent).not.toContain("/etc/systemd/system/rift-box.service");
    // Its token check is the file alone: it runs rift-browser, not rift-box, so waiting for
    // rift-box would add 40 s and a runner restart to every wake (review bot on #111).
    const checks = calls
      .filter((c) => c.path.endsWith("/commands"))
      .map((c) => (c.body as { command: string }).command);
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every((c) => !c.includes("rift-box.service"))).toBe(true);
    expect(checks).toContain("test -f /etc/rift/box.env");
  });

  it("re-creates a lost box under a fresh idempotency key", async () => {
    const { p, calls } = provider({
      "POST /sandboxes": [[202, sandbox("provisioning")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
      [`POST /sandboxes/${ID}/commands`]: [[200, { ok: true, exitCode: 0, timedOut: false }]],
    });
    await p.create({ boxId: "box-1", agentToken: TOKEN, replaces: "bx_oldoldol", size: "small" });
    expect(calls[0]?.headers.get("idempotency-key")).toBe("box-1:bx_oldoldol");
  });

  it("maps sandbox states and treats 404 as missing", async () => {
    for (const [state, want] of [
      ["idle", "running"],
      ["running", "running"],
      ["cloning", "starting"],
      ["archived", "stopped"],
      ["archiving", "stopped"],
      ["error", "error"],
    ] as const) {
      const { p } = provider({ [`GET /sandboxes/${ID}`]: [[200, sandbox(state)]] });
      expect(await p.status({ boxId: "b", externalId: ID })).toBe(want);
    }
    const { p } = provider({});
    expect(await p.status({ boxId: "b", externalId: ID })).toBe("missing");
  });

  it("treats a sandbox already gone as deleted, and reports any other failure", async () => {
    const gone = provider({ [`DELETE /sandboxes/${ID}`]: [[404, { error: "not_found" }]] });
    await gone.p.destroy({ boxId: "b", externalId: ID });
    const down = provider({ [`DELETE /sandboxes/${ID}`]: [[500, { error: "internal" }]] });
    await expect(down.p.destroy({ boxId: "b", externalId: ID })).rejects.toMatchObject({
      name: "BoxUnavailable",
      reason: "provider",
    });
  });

  it("resumes, stops, extends auto-stop and deletes with the confirm header", async () => {
    const { p, calls } = provider({
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      [`POST /sandboxes/${ID}/stop`]: [[202, { ok: true }]],
      [`PATCH /sandboxes/${ID}`]: [[200, sandbox("running")]],
      [`DELETE /sandboxes/${ID}`]: [[202, { ok: true }]],
    });
    const h = { boxId: "b", externalId: ID };
    await p.start(h, { boxId: "b", agentToken: TOKEN });
    await p.keepAlive(h);
    await p.stop(h);
    await p.destroy(h);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST /sandboxes/${ID}/resume`,
      `GET /sandboxes/${ID}`,
      `POST /sandboxes/${ID}/commands`, // the system files are there (OT-056)
      `POST /sandboxes/${ID}/commands`, // the token is there: nothing to install
      `POST /sandboxes/${ID}/commands`, // no agent install pending (ADR-0037)
      `PATCH /sandboxes/${ID}`,
      `POST /sandboxes/${ID}/stop`,
      `DELETE /sandboxes/${ID}`,
    ]);
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ ttlSeconds: 1800 });
    expect(calls.at(-1)?.headers.get("x-ascii-confirm-delete")).toBe(ID);
  });

  it("installs the agent's token again when a resume comes back without it (OT-055)", async () => {
    const { p, calls } = provider({
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("idle")]],
      // Restored onto another machine: /etc from the template, so `test -f` fails; then the
      // install helper runs. The system files are there (the first check).
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, { ok: true, exitCode: 1, timedOut: false }],
        [200, DONE],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    expect(
      await p.start({ boxId: "b", externalId: ID }, { boxId: "b", agentToken: TOKEN }),
    ).toEqual({
      tokenReinstalled: true,
    });
    const cmds = calls.filter((c) => c.path.endsWith("/commands")).map((c) => c.body);
    expect(cmds).toEqual([
      {
        command: `flock -s /tmp/rift-install-units.lock sh -c '${SYSTEM_CHECK}'`,
        timeoutSeconds: 60,
      },
      { command: HAS_TOKEN, timeoutSeconds: 30 },
      {
        // Checked again inside the box, under the token lock and with this call's own file: a
        // second waker neither reinstalls nor restarts, nor removes the other's file.
        command: expect.stringMatching(
          /^flock -s \/tmp\/rift-install-units\.lock flock \/tmp\/rift-token\.lock sh -c 'test -f \/etc\/rift\/box\.env && timeout 20 sh -c "until systemctl is-active --quiet rift-box\.service; do sleep 1; done" && rm -f (\/tmp\/rift-box-token-[0-9a-f]{12}\.env) \|\| sudo \/opt\/rift\/bin\/rift-install-token \1'$/,
        ),
        timeoutSeconds: 240,
      },
      // No agent install is pending (ADR-0037).
      { command: PENDING_CHECK, timeoutSeconds: 30 },
    ]);
    // The token travels only in a file body, never in a command line.
    expect(calls.find((c) => c.path.endsWith("/files"))?.body).toEqual({
      path: TOKEN_FILE,
      content: `BOX_AGENT_TOKEN=${TOKEN}\n`,
      encoding: "utf8",
    });
    expect(JSON.stringify(cmds)).not.toContain(TOKEN);
  });

  it("repairs a box already running without its token: Boat's 409, then the check (OT-055)", async () => {
    const { p, calls } = provider({
      [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "sandbox_running" }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
      // System files there; the wait for another's update (none); no token; the helper.
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, DONE],
        [200, { ok: true, exitCode: 1, timedOut: false }],
        [200, DONE],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    const h = { boxId: "b", externalId: ID };
    expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({ tokenReinstalled: true });
    expect(calls.filter((c) => c.path.endsWith("/files"))).toHaveLength(1);
    // Even without a bundle (the portal), a 409 wake waits on another process's update mark
    // before its token step could restart the agent mid-swap (review bot on #115).
    const wait = calls
      .filter((c) => c.path.endsWith("/commands"))
      .map((c) => (c.body as { command: string }).command)
      .find((c) => c.startsWith("sh -c 'i=0"));
    expect(wait).toContain("rift-agent-updating.");
    // No version comparison without a bundle.
    expect(wait).not.toContain("cat /opt/rift/box/VERSION");
  });

  it("recovers an agent update cut short after it stopped the agent, as part of the system check (review bot on #115)", () => {
    expect(SYSTEM_CHECK).toContain("[ -d /opt/rift/box ]");
    const sh = INSTALL_AGENT_SH;
    const recover = sh.slice(
      sh.indexOf('if [ "${1:-}" = "--recover" ]'),
      sh.indexOf('if [ "${1:-}" = "--promote" ]'),
    );
    expect(recover).toContain('if [ ! -d "$cur" ] && [ -d "$prev" ]; then');
    expect(recover).toContain(
      '[ -f "$cur/.unproven" ] && [ ! -f "$cur/VERSION.pending" ] && [ -d "$prev" ]',
    );
    expect(recover).toContain("restart || true");
  });

  it("counts a token another process installed first as done (two starts at once)", async () => {
    const { p } = provider({
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
      // Missing; our install fails (the other helper already took the /tmp file); now present.
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, { ok: true, exitCode: 1, timedOut: false }],
        [200, { ok: true, exitCode: 1, timedOut: false }],
        [200, DONE],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    const h = { boxId: "b", externalId: ID };
    expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({ tokenReinstalled: true });

    // Still missing after a failed install: that's a real failure.
    const broken = provider({
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
      [`POST /sandboxes/${ID}/commands`]: [
        [200, DONE],
        [200, { ok: true, exitCode: 1, timedOut: false }],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    await expect(broken.p.start(h, { boxId: "b", agentToken: TOKEN })).rejects.toMatchObject({
      name: "BoxUnavailable",
      reason: "provider",
    });
  });

  it("leaves a token that's there alone, and reports a check that can't run", async () => {
    const h = { boxId: "b", externalId: ID };
    const there = provider({
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
    });
    expect(await there.p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({});
    expect(there.calls.some((c) => c.path.endsWith("/files"))).toBe(false);

    const stuck = provider({
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
      [`POST /sandboxes/${ID}/commands`]: [[200, { ok: true, exitCode: null, timedOut: true }]],
    });
    await expect(stuck.p.start(h, { boxId: "b", agentToken: TOKEN })).rejects.toMatchObject({
      name: "BoxUnavailable",
      reason: "provider",
    });
  });

  it("puts back the system files a restore lost, before the token, and says so (OT-056)", async () => {
    const { p, calls } = provider(
      {
        [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
        [`GET /sandboxes/${ID}`]: [[200, sandbox("idle")]],
        // System files gone; the installer runs; the token is gone too, so its helper runs.
        [`POST /sandboxes/${ID}/commands`]: [
          [200, MISSING],
          [200, DONE],
          [200, MISSING],
          [200, DONE],
        ],
        [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
      },
      { egressHosts: ["tools.example.test"] },
    );
    expect(
      await p.start({ boxId: "b", externalId: ID }, { boxId: "b", agentToken: TOKEN }),
    ).toEqual({ systemRepaired: true, tokenReinstalled: true });
    const check = `${SYSTEM_FILES_CHECK} && grep -qxF tools.example.test /etc/rift/egress-hosts && ${AGENT_INTACT}`;
    const cmds = calls.filter((c) => c.path.endsWith("/commands")).map((c) => c.body);
    const files = calls.filter((c) => c.path.endsWith("/files")).map((c) => c.body);
    const units = (files[0] as { path: string }).path;
    const agent = (files[1] as { path: string }).path;
    expect(cmds.slice(0, 2)).toEqual([
      // Under the lock (shared): it can't pass while another waker's installer is part-way through.
      { command: `flock -s /tmp/rift-install-units.lock sh -c '${check}'`, timeoutSeconds: 60 },
      {
        // Under a lock, checked again inside it: a second waker doesn't restart the agent again.
        // An interrupted agent update is recovered first, then the system files go back.
        // Each installer from its own random /tmp name, checked and copied to root's directory,
        // and run from there, never from /tmp (review bot on #115).
        command: `flock /tmp/rift-install-units.lock sh -c '${check} && rm -f ${units} ${agent} || { ${stage(units, "units")} && ${stage(agent, "agent")} && { sudo bash /var/lib/rift-scripts/install-agent.sh --recover tools.example.test; sudo bash /var/lib/rift-scripts/install-units.sh tools.example.test; }; }'`,
        timeoutSeconds: 180,
      },
    ]);
    expect(files[0]).toEqual({
      path: STAGED("units"),
      content: INSTALL_UNITS_SH,
      encoding: "utf8",
    });
    expect(files[1]).toEqual({
      path: STAGED("agent"),
      content: INSTALL_AGENT_SH,
      encoding: "utf8",
    });
    // The installer goes in first: the token's helper restarts the agent, which needs its unit.
    expect((files[2] as { path: string }).path).toMatch(
      /^\/tmp\/rift-box-token-[0-9a-f]{12}\.env$/,
    );
    expect(JSON.stringify(cmds)).not.toContain(TOKEN);
  });

  it("counts a repair another process finished first as done, and fails the wake when ours fails", async () => {
    const h = { boxId: "b", externalId: ID };
    // Missing; by the time our run takes the lock the other installer is done, so the check inside
    // the lock passes and the run exits 0; then the token is there.
    const raced = provider({
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
      [`POST /sandboxes/${ID}/commands`]: [
        [200, MISSING],
        [200, DONE],
      ],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
    });
    expect(await raced.p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({
      systemRepaired: true,
    });

    // Our installer fails part-way (its files may all be written by then): the wake fails, and no
    // token step runs on a box whose agent wasn't restarted.
    for (const failed of [MISSING, { ok: true, exitCode: null, timedOut: true }]) {
      const broken = provider({
        [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
        [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
        [`POST /sandboxes/${ID}/commands`]: [
          [200, MISSING],
          [200, failed],
          [200, DONE],
        ],
        [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
      });
      await expect(broken.p.start(h, { boxId: "b", agentToken: TOKEN })).rejects.toMatchObject({
        name: "BoxUnavailable",
        reason: "provider",
      });
      expect(broken.calls.filter((c) => c.path.endsWith("/commands"))).toHaveLength(2);
    }
  });

  it("refuses an egress host that isn't a plain hostname", () => {
    expect(
      () =>
        new BoatBoxProvider({
          apiKey: "boat_test_not_real",
          template: "rift-box-v1",
          egressHosts: ["tools.example.test; reboot"],
        }),
    ).toThrow(/bad egress host/);
  });

  it("sends the installer the template's bootstrap runs, unchanged", () => {
    const sh = readFileSync(
      fileURLToPath(new URL("../../../apps/box/deploy/boat/install-units.sh", import.meta.url)),
      "utf8",
    );
    expect(INSTALL_UNITS_SH).toBe(sh);
  });

  it("sends the agent updater the repository has, unchanged (ADR-0037)", () => {
    const sh = readFileSync(
      fileURLToPath(new URL("../../../apps/box/deploy/boat/install-agent.sh", import.meta.url)),
      "utf8",
    );
    expect(INSTALL_AGENT_SH).toBe(sh);
  });

  describe("updates the box agent in place on a wake (ADR-0037)", () => {
    const VERSION = "a".repeat(64);
    const bundle = { data: Buffer.alloc(7 * 1024 * 1024, 7), version: VERSION };
    const h = { boxId: "b", externalId: ID };
    const wake = (commands: Array<[number, unknown]>) =>
      provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
          [`POST /sandboxes/${ID}/commands`]: commands,
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle, egressHosts: ["tools.example.test"] },
      );

    // A resume refused for its size, then `second` for the fallback resume at the size it has.
    const resumed = (
      second: [number, unknown],
      // System files there; agent older; install ok; token there; nothing pending.
      commands: Array<[number, unknown]> = [
        [200, DONE],
        [200, MISSING],
        [200, DONE],
        [200, DONE],
        [200, MISSING],
      ],
    ) =>
      provider(
        {
          [`GET /sandboxes/${ID}`]: [
            [200, typed("archived", "default")],
            [200, typed("ready", "default")],
          ],
          [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "type_too_small" }], second],
          [`POST /sandboxes/${ID}/commands`]: commands,
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
    it("leaves an agent already at this version alone: one check, nothing sent", async () => {
      // System files there, agent current, token there, nothing pending.
      const { p, calls } = wake([
        [200, DONE],
        [200, DONE],
        [200, DONE],
        [200, MISSING],
      ]);
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({});
      expect(calls.some((c) => c.path.endsWith("/files"))).toBe(false);
      // Its own update mark, so one updater's failure never clears another's (review bot on #115).
      expect(commandsRun(calls)[1]).toBe(
        `flock -s /tmp/rift-install-units.lock sh -c '{ test "$(cat /opt/rift/box/VERSION 2>/dev/null)" = ${VERSION} || test "$(cat /opt/rift/box/VERSION.pending 2>/dev/null)" = ${VERSION}; } || { touch ${(/touch (\/tmp\/rift-agent-updating\.[0-9a-f]{12});/.exec(commandsRun(calls)[1] ?? "") ?? [])[1]}; exit 1; }'`,
      );
    });

    it("sends an older agent the bundle in parts and the hash-checked installer, under the lock", async () => {
      // System files there; agent older; install ok; token there; nothing pending.
      const { p, calls } = wake([
        [200, DONE],
        [200, MISSING],
        [200, DONE],
        [200, DONE],
        [200, MISSING],
      ]);
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({
        agentUpdated: { to: VERSION },
      });
      const files = calls.filter((c) => c.path.endsWith("/files")).map((c) => c.body as never);
      // This call's own part paths, so two creators can't take each other's (review bot on #115).
      const paths = files.map((f: { path: string }) => f.path);
      const tgz = /^(\/tmp\/rift-box-agent-[0-9a-f]{12}\.tgz)\.part0$/.exec(paths[0] ?? "")?.[1];
      const mark = /touch (\/tmp\/rift-agent-updating\.[0-9a-f]{12});/.exec(
        commandsRun(calls)[1] ?? "",
      )?.[1];
      expect(mark).toBeDefined();
      expect(tgz).toBeDefined();
      expect(paths).toEqual([`${tgz}.part0`, `${tgz}.part1`, `${tgz}.part2`, STAGED("agent")]);
      const staged = paths[3] ?? "";
      expect((files[0] as unknown as { encoding: string }).encoding).toBe("base64");
      const joined = Buffer.concat(
        files.slice(0, 3).map((f: { content: string }) => Buffer.from(f.content, "base64")),
      );
      expect(joined.equals(bundle.data)).toBe(true);
      expect(commandsRun(calls)[2]).toBe(
        `flock /tmp/rift-install-units.lock sh -c 'if { test "$(cat /opt/rift/box/VERSION 2>/dev/null)" = ${VERSION} || test "$(cat /opt/rift/box/VERSION.pending 2>/dev/null)" = ${VERSION}; }; then rm -f ${tgz}.part0 ${tgz}.part1 ${tgz}.part2 ${staged} ${mark}; exit 10; fi; { ${stage(staged, "agent")} && cat ${tgz}.part0 ${tgz}.part1 ${tgz}.part2 > ${tgz} && rm -f ${tgz}.part0 ${tgz}.part1 ${tgz}.part2 && sudo bash /var/lib/rift-scripts/install-agent.sh ${tgz} ${VERSION} tools.example.test; } || { rc=$?; sudo bash /var/lib/rift-scripts/install-agent.sh --recover tools.example.test; rm -f ${mark}; exit $rc; }; rm -f ${mark}'`,
      );
    });

    it("records a new box's agent version only once its token has it running (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          "POST /sandboxes": [[202, sandbox("ready")]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
          // System files there; agent older; install ok (no token: VERSION.pending); no token;
          // helper ok; then the promotion. VERSION.pending is there.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, DONE],
          ],
          PENDING: [[200, DONE]],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
      expect(await p.create({ boxId: "b", agentToken: TOKEN, size: "small" })).toMatchObject({
        agentUpdated: { to: VERSION },
      });
      const run = commandsRun(calls);
      expect(run.at(-1)).toBe(
        `flock /tmp/rift-install-units.lock sh -c 'test ! -f /opt/rift/box/VERSION.pending && rm -f ${
          ((calls.filter((c) => c.path.endsWith("/files")).at(-1)?.body ?? {}) as { path: string })
            .path
        } || { ${stage(
          ((calls.filter((c) => c.path.endsWith("/files")).at(-1)?.body ?? {}) as { path: string })
            .path,
          "agent",
        )} && sudo bash /var/lib/rift-scripts/install-agent.sh --promote; }'`,
      );
      // After the token helper, never before it.
      expect(run.findIndex((c) => c.includes("rift-install-token"))).toBeLessThan(run.length - 1);
    });

    it("reports a new box's update as failed when its agent never listens, so it isn't promoted (review bot on #115)", async () => {
      const { p } = provider(
        {
          "POST /sandboxes": [[202, sandbox("ready")]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
          // As above, but `--promote` finds no agent listening, rolls back and exits 5.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, { ok: true, exitCode: 5, timedOut: false }],
          ],
          PENDING: [[200, DONE]],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
      expect(await p.create({ boxId: "b", agentToken: TOKEN, size: "small" })).toMatchObject({
        agentUpdateFailed: { to: VERSION, step: "start" },
      });
    });

    it("removes its update mark when the upload fails, so other wakers don't wait for nothing (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
          // System files there; agent older; (upload fails) the mark removed; token there;
          // nothing pending.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, DONE],
            [200, MISSING],
          ],
          [`PUT /sandboxes/${ID}/files`]: [[500, { ok: false, code: "internal" }]],
        },
        { agentBundle: bundle },
      );
      expect(
        await p.start({ boxId: "b", externalId: ID }, { boxId: "b", agentToken: TOKEN }),
      ).toMatchObject({
        agentUpdateFailed: { to: VERSION, step: "upload" },
      });
      // After waiting out any installer, and only its own mark.
      expect(
        commandsRun(calls).some((c) =>
          /^flock -s \/tmp\/rift-install-units\.lock rm -f \/tmp\/rift-agent-updating\.[0-9a-f]{12}$/.test(
            c,
          ),
        ),
      ).toBe(true);
    });

    it("never moves a file until the agent is idle and stopped, and marks a new tree unproven (review bot on #115)", () => {
      const sh = INSTALL_AGENT_SH;
      const stop = sh.indexOf("systemctl stop rift-box.service");
      expect(sh.indexOf("if ! idle; then")).toBeLessThan(stop);
      expect(stop).toBeLessThan(sh.indexOf('mv "$new" "$cur"'));
      expect(sh.indexOf('touch "$new/.unproven"')).toBeLessThan(sh.indexOf('mv "$new" "$cur"'));
      expect(sh).toContain('[ -f "$cur/.unproven" ] && [ -d "$prev" ]');
    });

    it("writes VERSION only after the new agent is proven, and only VERSION.pending without a token", () => {
      const sh = INSTALL_AGENT_SH;
      const proven = sh.indexOf('echo "$want" > "$cur/VERSION"');
      expect(proven).toBeGreaterThan(sh.indexOf("restart || rollback"));
      expect(sh.match(/> "\$[a-z]+\/VERSION"/g)).toHaveLength(1);
      expect(sh).toContain('echo "$want" > "$cur/VERSION.pending"');
      expect(sh).toContain("AbortSignal.timeout(5000)");
    });

    it("reports nothing when another updater installed first (exit 10), not an update of its own (review bot on #115)", async () => {
      const { p } = wake([
        [200, DONE],
        [200, MISSING],
        [200, { ok: true, exitCode: 10, timedOut: false }],
        [200, DONE],
      ]);
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({});
    });

    it("removes its own mark when the version check's answer is lost (review bot on #115)", async () => {
      const { p, calls } = wake([
        [200, DONE],
        [500, { ok: false, code: "internal" }],
        [200, DONE],
        [200, DONE],
      ]);
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toMatchObject({
        agentUpdateFailed: { step: "check" },
      });
      expect(
        commandsRun(calls).some((c) =>
          /^flock -s \/tmp\/rift-install-units\.lock rm -f \/tmp\/rift-agent-updating\.[0-9a-f]{12}$/.test(
            c,
          ),
        ),
      ).toBe(true);
    });

    it("never fails the wake: a failed install is reported and the box keeps its agent", async () => {
      // System files there; agent older; install rolled back (5); the recovery under the lock
      // (a no-op on a whole tree); token there.
      const { p } = wake([
        [200, DONE],
        [200, MISSING],
        [200, { ok: true, exitCode: 5, timedOut: false }],
        [200, DONE],
        [200, DONE],
      ]);
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({
        agentUpdateFailed: { to: VERSION, step: "install" },
      });
    });

    it("leaves a box another process already woke alone: it may be mid-turn (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "already_running" }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
          // System files there; the wait; token there; nothing pending.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, DONE],
            [200, DONE],
            [200, MISSING],
          ],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({});
      expect(calls.some((c) => c.path.endsWith("/files"))).toBe(false);
      const run = commandsRun(calls);
      expect(run.some((c) => c.includes("rift-install-agent"))).toBe(false);
      // It waits out an update the other process may be running, then takes the units lock
      // shared, so it isn't handed an agent the installer is about to stop (review bot on #115).
      const wait = run.find((c) => c.startsWith("sh -c 'i=0"));
      expect(wait).toMatch(/^sh -c 'i=0; while \[ \$i -lt 120 \]/);
      expect(wait).toContain("-mmin -4");
      // Then, once no update is under way, the tree must be whole (or it's recovered).
      expect(wait).toContain('flock -s /tmp/rift-install-units.lock sh -c "{ [ -d /opt/rift/box ]');
      expect(wait?.endsWith("|| exit 3'")).toBe(true);
    });

    it("still updates after its own fallback resume: a refused size isn't another process (review bot on #115)", async () => {
      const spec = { boxId: "b", agentToken: TOKEN, size: "small" as const };
      const ours = resumed([202, { ok: true }]);
      expect(await ours.p.start(h, spec)).toMatchObject({ agentUpdated: { to: VERSION } });
      // The fallback itself got a 409: someone else woke it, so it's left alone.
      const theirs = resumed(
        [409, { ok: false, code: "already_running" }],
        [
          [200, DONE],
          [200, DONE],
          [200, DONE],
          [200, MISSING],
        ],
      );
      expect(await theirs.p.start(h, spec)).not.toHaveProperty("agentUpdated");
      expect(commandsRun(theirs.calls).some((c) => c.includes("rift-install-agent"))).toBe(false);
    });

    it("promotes or rolls back an install another process left pending, even on a wake it didn't resume (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "already_running" }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
          // System files there; the wait; token there; VERSION.pending there; promotion fails.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, DONE],
            [200, DONE],
            [200, { ok: true, exitCode: 5, timedOut: false }],
          ],
          PENDING: [[200, DONE]],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({
        agentUpdateFailed: { to: VERSION, step: "start" },
      });
      expect(commandsRun(calls).at(-1)).toContain("--promote");
    });

    it("puts box.prev back when a swap was cut off between its two moves (review bot on #115)", () => {
      const sh = INSTALL_AGENT_SH;
      const restore = sh.indexOf(
        'if [ ! -d "$cur" ] && [ -d "$prev" ]; then mv "$prev" "$cur"; fi',
      );
      expect(restore).toBeGreaterThan(0);
      expect(restore).toBeLessThan(sh.indexOf('rm -rf "$prev"\nif [ -d "$cur" ]'));
    });

    it("recovers after an install that timed out instead of only clearing the mark (review bot on #115)", async () => {
      const { p, calls } = wake([
        [200, DONE],
        [200, MISSING],
        [200, { ok: true, exitCode: null, timedOut: true }],
        [200, DONE],
        [200, DONE],
      ]);
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toMatchObject({
        agentUpdateFailed: { to: VERSION, step: "install" },
      });
      const run = commandsRun(calls);
      expect(
        run.some((c) =>
          /^flock \/tmp\/rift-install-units\.lock sh -c '\{ test -O \/tmp\/rift-install-agent-[0-9a-f]{12}\.sh .*\} && sudo bash \/var\/lib\/rift-scripts\/install-agent\.sh --recover tools\.example\.test && rm -f \/tmp\/rift-agent-updating\.[0-9a-f]{12}'$/.test(
            c,
          ),
        ),
      ).toBe(true);
      expect(run.some((c) => c.startsWith("rm -f /tmp/rift-agent-updating"))).toBe(false);
    });

    it("recovers when the install call itself fails, as for a timeout (review bot on #115)", async () => {
      const { p, calls } = wake([
        [200, DONE],
        [200, MISSING],
        [500, { ok: false, code: "internal" }],
        [200, DONE],
        [200, DONE],
      ]);
      expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toMatchObject({
        agentUpdateFailed: { to: VERSION, step: "install" },
      });
      const run = commandsRun(calls);
      expect(run.some((c) => c.includes("--recover"))).toBe(true);
      expect(run.some((c) => c.startsWith("rm -f /tmp/rift-agent-updating"))).toBe(false);
    });

    it("saves the system files before an update, and restores them when the old tree has no units script (review bot on #115)", () => {
      const sh = INSTALL_AGENT_SH;
      // Before the agent is stopped: a backup that fails (a full disk) changes nothing (exit 7).
      expect(sh.indexOf("if ! save_system; then")).toBeGreaterThan(0);
      expect(sh.indexOf("if ! save_system; then")).toBeLessThan(
        sh.indexOf("systemctl stop rift-box.service"),
      );
      expect(sh).toContain("exit 7");
      const restore = sh.slice(
        sh.indexOf("restore_units() {"),
        sh.indexOf("# Puts the previous agent back"),
      );
      expect(restore).toContain('tar -xzf "$system_backup" -C /');
      expect(sh.slice(sh.indexOf("rollback() {"))).toContain('restore_units "$@"');
    });

    it("fails the wake when an interrupted update can't be recovered (review bot on #115)", async () => {
      const timedOut = { ok: true, exitCode: null, timedOut: true };
      const { p } = wake([
        [200, DONE],
        [200, MISSING],
        [200, timedOut],
        [200, timedOut],
      ]);
      await expect(p.start(h, { boxId: "b", agentToken: TOKEN })).rejects.toMatchObject({
        name: "BoxUnavailable",
        reason: "provider",
      });
    });

    it("a 409 waker fails its wait while the other's mark is still fresh after the loop (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "already_running" }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
        },
        { agentBundle: bundle },
      );
      await p.start(h, { boxId: "b", agentToken: TOKEN });
      const wait = commandsRun(calls).find((c) => c.startsWith("sh -c 'i=0"));
      expect(wait).toContain("done; if find /tmp -maxdepth 1 -name rift-agent-updating.");
      expect(wait).toContain("then exit 1; fi; flock -s /tmp/rift-install-units.lock sh -c");
    });

    it("settles a --promote call that timed out before handing the box out, or fails the wake (review bot on #115)", async () => {
      const timedOut = { ok: true, exitCode: null, timedOut: true };
      const make = (settled: unknown) =>
        provider(
          {
            [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
            [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
            // System files there; token there; promotion times out; then the settle check.
            [`POST /sandboxes/${ID}/commands`]: [
              [200, DONE],
              [200, DONE],
              [200, timedOut],
              [200, settled],
            ],
            PENDING: [[200, DONE]],
            [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
          },
          {},
        );
      const settled = make(DONE);
      expect(await settled.p.start(h, { boxId: "b", agentToken: TOKEN })).toMatchObject({
        agentUpdateFailed: { step: "start" },
      });
      expect(commandsRun(settled.calls).at(-1)).toContain(
        "test ! -f /opt/rift/box/VERSION.pending && ",
      );
      await expect(
        make(MISSING).p.start(h, { boxId: "b", agentToken: TOKEN }),
      ).rejects.toMatchObject({ name: "BoxUnavailable" });
    });

    it("proves a pending install on a wake with no bundle, such as the portal's (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
          PENDING: [[200, DONE]],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        {},
      );
      await p.start(h, { boxId: "b", agentToken: TOKEN });
      expect(commandsRun(calls).at(-1)).toContain("--promote");
    });

    it("waits on a fresh update mark whatever its own version, during a deploy (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "already_running" }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
        },
        { agentBundle: bundle },
      );
      await p.start(h, { boxId: "b", agentToken: TOKEN });
      const wait = commandsRun(calls).find((c) => c.startsWith("sh -c 'i=0"));
      // The mark comes first and alone; the version only decides the 10 s grace.
      expect(wait).toMatch(
        /while \[ \$i -lt 120 \] && \{ find \/tmp -maxdepth 1 -name rift-agent-updating/,
      );
      expect(wait).toContain(
        `|| { ! test "$(cat /opt/rift/box/VERSION 2>/dev/null)" = ${VERSION} && [ $i -lt 10 ]; }`,
      );
    });

    it("fails a 409 wake whose wait for another's update runs out, rather than hand out a stopped agent (review bot on #115)", async () => {
      const timedOut = { ok: true, exitCode: null, timedOut: true };
      const { p } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "already_running" }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
          // System files there; the wait runs out; the lock is still held.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, timedOut],
            [200, timedOut],
          ],
        },
        { agentBundle: bundle },
      );
      await expect(p.start(h, { boxId: "b", agentToken: TOKEN })).rejects.toMatchObject({
        name: "BoxUnavailable",
        reason: "provider",
      });
    });

    it("recovers a tree another updater left broken before handing out a 409 wake (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "already_running" }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
          // System files there; the wait ends with a broken tree (3); the recovery; token there.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, { ok: true, exitCode: 3, timedOut: false }],
            [200, DONE],
            [200, DONE],
          ],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
      await p.start(h, { boxId: "b", agentToken: TOKEN });
      expect(commandsRun(calls).some((c) => c.includes("--recover"))).toBe(true);
    });

    it("never runs a script from /tmp as root, on an update, a promotion or a recovery (review bot on #115)", async () => {
      const { p, calls } = provider(
        {
          "POST /sandboxes": [[202, sandbox("ready")]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
          // System files missing (repair); agent older; install; no token; helper; promotion.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, MISSING],
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, DONE],
          ],
          PENDING: [[200, DONE]],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
      await p.create({ boxId: "b", agentToken: TOKEN, size: "small" });
      const run = commandsRun(calls);
      expect(run.some((c) => /sudo bash \/tmp\//.test(c))).toBe(false);
      expect(
        run.filter((c) => c.includes("sudo bash /var/lib/rift-scripts/")).length,
      ).toBeGreaterThanOrEqual(3);
    });

    it("keeps the proven system backup when updating over a tree that was never proven (review bot on #115)", () => {
      expect(INSTALL_AGENT_SH).toContain(
        'if [ -f "$cur/.unproven" ] && [ -f "$system_backup" ]; then',
      );
    });

    it("rolls back a new bundle whose token start fails, instead of leaving the box down (review bot on #115)", async () => {
      const failed = { ok: true, exitCode: 1, timedOut: false };
      const { p, calls } = provider(
        {
          "POST /sandboxes": [[202, sandbox("ready")]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
          // System files there; agent older; install ok (pending); no token; the helper's restart
          // fails; still no token; `--promote` finds it not listening and rolls back (5); the
          // previous agent runs on the token.
          [`POST /sandboxes/${ID}/commands`]: [
            [200, DONE],
            [200, MISSING],
            [200, DONE],
            [200, MISSING],
            [200, failed],
            [200, MISSING],
            [200, { ok: true, exitCode: 5, timedOut: false }],
            [200, DONE],
          ],
          PENDING: [[200, DONE]],
          [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
        },
        { agentBundle: bundle },
      );
      expect(await p.create({ boxId: "b", agentToken: TOKEN, size: "small" })).toMatchObject({
        agentUpdateFailed: { to: VERSION, step: "start" },
      });
      expect(commandsRun(calls).some((c) => c.includes("--promote"))).toBe(true);
    });

    it("does nothing without a bundle, or for a template that isn't the household box", async () => {
      const none = provider({
        [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
        [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
      });
      expect(await none.p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({});
      const browser = provider(
        {
          [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
          [`GET /sandboxes/${ID}`]: [[200, sandbox("running")]],
        },
        { agentBundle: bundle, householdSystem: false },
      );
      await browser.p.start(h, { boxId: "b", agentToken: TOKEN });
      expect(browser.calls.some((c) => c.path.endsWith("/files"))).toBe(false);
    });
  });

  it("sends the route token as Boat's _port_auth cookie, never as ?_token (spike 2026-10-18)", async () => {
    const { p, calls } = provider({
      [`POST /sandboxes/${ID}/host`]: [
        [200, { ok: true, url: "https://swift-otter-9021-4900.on.boat.dev?_token=route-secret" }],
      ],
    });
    const access = await p.endpoint({ boxId: "b", externalId: ID });
    expect(access).toEqual({
      url: "https://swift-otter-9021-4900.on.boat.dev",
      headers: { cookie: "_port_auth=route-secret" },
      workspaceRoot: "/home/user/workspace",
    });
    expect(calls[0]?.body).toEqual({ port: 4900, localhost: true });

    // Boat's route as measured: the cookie passes; `?_token=` redirects and fetch, following
    // without the cookie, ends at 403; nothing at all is 403.
    const seen: Array<{ url: string; cookie: string | null; auth: string | null }> = [];
    const route = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const h = new Headers(init?.headers);
      seen.push({ url: url.toString(), cookie: h.get("cookie"), auth: h.get("authorization") });
      if (url.searchParams.has("_token")) return new Response(null, { status: 302 });
      return new Response("{}", {
        status: h.get("cookie") === "_port_auth=route-secret" ? 200 : 403,
      });
    }) as typeof fetch;
    const endpoint = { ...access, boxId: "b", token: TOKEN };
    expect(await boxHealthy(endpoint, 1_000, route)).toBe(true);
    expect(seen[0]).toEqual({
      url: "https://swift-otter-9021-4900.on.boat.dev/health",
      cookie: "_port_auth=route-secret",
      auth: `Bearer ${TOKEN}`,
    });
    expect(boxHeaders(endpoint)).toMatchObject({ "x-rift-box-token": TOKEN });
  });

  it("reports start limits and billing as capacity, without leaking bodies", async () => {
    const { p } = provider({
      "POST /sandboxes": [[429, { ok: false, code: "rate_limited", message: "secret-ish" }]],
    });
    const err = await p
      .create({ boxId: "b", agentToken: TOKEN, size: "small" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BoxUnavailable);
    expect((err as BoxUnavailable).reason).toBe("capacity");
    expect((err as Error).message).toBe("Boat create failed: 429 rate_limited");
  });

  it("creates at the type of the class asked for, and never without one", async () => {
    const routes = {
      "POST /sandboxes": [[202, sandbox("provisioning")]] as Array<[number, unknown]>,
      [`GET /sandboxes/${ID}`]: [[200, typed("ready", "default")]] as Array<[number, unknown]>,
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]] as Array<[number, unknown]>,
      [`POST /sandboxes/${ID}/commands`]: [
        [200, { ok: true, exitCode: 0, timedOut: false }],
      ] as Array<[number, unknown]>,
    };
    const { p, calls } = provider(routes);
    const box = { boxId: "b", agentToken: TOKEN };
    expect(await p.create({ ...box, size: "standard" })).toEqual({
      externalId: ID,
      size: "standard",
    });
    expect(calls[0]?.body).toMatchObject({ type: "default" });
    await expect(p.create(box)).rejects.toThrow(/size/);
    // The deprecated fixed type (BOAT_MACHINE_TYPE) applies to creates too.
    const fixed = provider(routes, { machineType: "large" });
    await fixed.p.create({ ...box, size: "small" });
    expect(fixed.calls[0]?.body).toMatchObject({ type: "large" });
  });

  it("recovers a create whose lost response asked for another class (idempotency key bound to the body)", async () => {
    // Boat: "reusing a key with a different body returns 409 idempotency_key_reused".
    const boat = fakeBoat({
      [`GET /sandboxes/${ID}`]: [[200, typed("ready", "small")]],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
      [`POST /sandboxes/${ID}/commands`]: [[200, { ok: true, exitCode: 0, timedOut: false }]],
    });
    const f = (async (input: string | URL, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as { type?: string }) : {};
      if (String(input).endsWith("/sandboxes") && body.type !== "small") {
        await boat.f(input, init); // recorded
        return new Response(JSON.stringify({ ok: false, code: "idempotency_key_reused" }), {
          status: 409,
        });
      }
      if (String(input).endsWith("/sandboxes")) {
        await boat.f(input, init);
        return new Response(JSON.stringify(sandbox("provisioning")), { status: 202 });
      }
      return boat.f(input, init);
    }) as typeof fetch;
    const p = new BoatBoxProvider({
      apiKey: "boat_test_not_real",
      template: "rift-box-v1",
      fetch: f,
      sleep: async () => undefined,
    });
    const created = await p.create({ boxId: "b", agentToken: TOKEN, size: "standard" });
    // The earlier small create's sandbox, reported as what it is; the next start resizes it.
    expect(created).toEqual({ externalId: ID, size: "small" });
    const creates = boat.calls.filter((c) => c.method === "POST" && c.path === "/sandboxes");
    expect(creates.map((c) => (c.body as { type: string }).type)).toEqual(["default", "small"]);
    expect(new Set(creates.map((c) => c.headers.get("idempotency-key")))).toEqual(new Set(["b"]));
  });

  it("maps size classes to Boat types on resume", async () => {
    const routes = {
      [`GET /sandboxes/${ID}`]: [[200, typed("ready", "small")]] as Array<[number, unknown]>,
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]] as Array<[number, unknown]>,
    };
    for (const [size, over, want] of [
      ["small", {}, "small"],
      ["standard", {}, "default"],
      ["large", {}, "large"],
      // xlarge only when explicitly allowed by config.
      ["large", { largeType: "xlarge" }, "xlarge"],
      // The deprecated fixed type (BOAT_MACHINE_TYPE) wins over the class.
      ["small", { machineType: "default" }, "default"],
    ] as const) {
      const run = provider(routes, over);
      await run.p.start({ boxId: "b", externalId: ID }, { boxId: "b", agentToken: TOKEN, size });
      const resume = run.calls.find((c) => c.path.endsWith("/resume"));
      expect(resume?.body).toEqual({ ttlSeconds: 1800, type: want });
    }
  });

  it("resumes at a new type only once the stop has archived, and reports it", async () => {
    const { p, calls } = provider({
      [`GET /sandboxes/${ID}`]: [
        [200, typed("archiving", "small")],
        [200, typed("archived", "small")],
        [200, typed("provisioning", "large")],
        [200, typed("ready", "large")],
      ],
      [`POST /sandboxes/${ID}/resume`]: [[202, { ok: true }]],
    });
    const h = { boxId: "b", externalId: ID };
    expect(await p.start(h, { boxId: "b", agentToken: TOKEN, size: "large" })).toEqual({
      size: "large",
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /sandboxes/${ID}`,
      `GET /sandboxes/${ID}`,
      `POST /sandboxes/${ID}/resume`,
      `GET /sandboxes/${ID}`,
      `GET /sandboxes/${ID}`,
      `POST /sandboxes/${ID}/commands`, // the system files check (OT-056)
      `POST /sandboxes/${ID}/commands`, // the token check (OT-055)
      `POST /sandboxes/${ID}/commands`, // no agent install pending (ADR-0037)
    ]);
    expect(calls[2]?.body).toEqual({ ttlSeconds: 1800, type: "large" });
  });

  it("keeps the current size when Boat refuses the type (shrink onto a smaller disk, plan)", async () => {
    for (const [status, code] of [
      [409, "type_too_small"],
      [403, "machine_class_plan_required"],
    ] as const) {
      const { p, calls } = provider({
        [`GET /sandboxes/${ID}`]: [
          [200, typed("archived", "default")],
          [200, typed("ready", "default")],
        ],
        [`POST /sandboxes/${ID}/resume`]: [
          [status, { ok: false, code }],
          [202, { ok: true }],
        ],
      });
      const started = await p.start(
        { boxId: "b", externalId: ID },
        { boxId: "b", agentToken: TOKEN, size: "small" },
      );
      expect(started).toEqual({ size: "standard" });
      const resumes = calls.filter((c) => c.path.endsWith("/resume")).map((c) => c.body);
      expect(resumes).toEqual([{ ttlSeconds: 1800, type: "small" }, { ttlSeconds: 1800 }]);
    }
  });

  it("treats another 409 on resume as already waking, and other errors as unavailable", async () => {
    const waking = provider({
      [`GET /sandboxes/${ID}`]: [[200, typed("ready", "small")]],
      [`POST /sandboxes/${ID}/resume`]: [[409, { ok: false, code: "sandbox_running_stop_first" }]],
    });
    const h = { boxId: "b", externalId: ID };
    const spec = { boxId: "b", agentToken: TOKEN, size: "standard" as const };
    // Running already (someone else woke it): used at the size it has.
    expect(await waking.p.start(h, spec)).toEqual({ size: "small" });

    const limited = provider({
      [`GET /sandboxes/${ID}`]: [[200, typed("archived", "small")]],
      [`POST /sandboxes/${ID}/resume`]: [[429, { ok: false, code: "rate_limited" }]],
    });
    const err = await limited.p.start(h, spec).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BoxUnavailable);
    expect((err as BoxUnavailable).reason).toBe("capacity");
  });

  it("resumes a stopping box at once when the size is unchanged, without waiting for the archive", async () => {
    const { p, calls } = provider({
      [`GET /sandboxes/${ID}`]: [[200, typed("ready", "small")]],
      [`POST /sandboxes/${ID}/resume`]: [[202, typed("archiving", "small")]],
    });
    const h = { boxId: "b", externalId: ID };
    expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({ size: "small" });
    // No state read before the resume: "a resume during `stopping` takes back the same machine".
    // resume, up, system files, token, nothing pending
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "POST", "POST", "POST"]);
  });

  it("waits for the archive and resumes again when Boat turns a resume of a stopping box away", async () => {
    const { p, calls } = provider({
      [`POST /sandboxes/${ID}/resume`]: [
        [409, { ok: false, code: "sandbox_stopping" }],
        [202, typed("archived", "small")],
      ],
      [`GET /sandboxes/${ID}`]: [
        [200, typed("archiving", "small")],
        [200, typed("archiving", "small")],
        [200, typed("archived", "small")],
        [200, typed("ready", "small")],
      ],
    });
    const h = { boxId: "b", externalId: ID };
    expect(await p.start(h, { boxId: "b", agentToken: TOKEN })).toEqual({ size: "small" });
    expect(calls.filter((c) => c.path.endsWith("/resume"))).toHaveLength(2);
  });

  it("reports Boat's prices and the plan's start limit for the fleet's cost cap", () => {
    expect(provider({}).p.pricing).toEqual({
      hourlyUsd: { small: 0.018, standard: 0.036, large: 0.072 },
      startsPerDay: 200,
    });
    const big = provider({}, { largeType: "xlarge", startsPerDay: 840 }).p.pricing;
    expect(big.hourlyUsd.large).toBe(0.2);
    expect(big.startsPerDay).toBe(840);
  });

  it("refuses ids that aren't Boat sandbox ids", async () => {
    const { p } = provider({});
    await expect(p.status({ boxId: "b", externalId: "../../me" })).rejects.toThrow(/sandbox id/);
  });
});

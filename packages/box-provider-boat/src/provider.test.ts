import { BoxUnavailable } from "@rift/box-manager";
import { describe, expect, it } from "vitest";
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
    const queue = routes[`${method} ${path}`];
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

function provider(
  routes: Record<string, Array<[number, unknown]>>,
  over: Partial<BoatBoxProviderOptions> = {},
) {
  const boat = fakeBoat(routes);
  const p = new BoatBoxProvider({
    apiKey: "boat_test_not_real",
    template: "rift-box-v1",
    fetch: boat.f,
    sleep: async () => undefined,
    ...over,
  });
  return { p, calls: boat.calls };
}
const typed = (state: string, type: string) => ({ ok: true, sandbox: { id: ID, state, type } });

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
      [`POST /sandboxes/${ID}/commands`]: [[200, { ok: true, exitCode: 0, timedOut: false }]],
    });
    const box = { boxId: "01a12c9a-3c49-7125-be96-9a19350e3001", agentToken: TOKEN };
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
      path: "/tmp/rift-box-token.env",
      content: `BOX_AGENT_TOKEN=${TOKEN}\n`,
      encoding: "utf8",
    });
    const cmd = calls.find((c) => c.path.endsWith("/commands"));
    expect(JSON.stringify(cmd?.body)).not.toContain(TOKEN);
  });

  it("re-creates a lost box under a fresh idempotency key", async () => {
    const { p, calls } = provider({
      "POST /sandboxes": [[202, sandbox("provisioning")]],
      [`GET /sandboxes/${ID}`]: [[200, sandbox("ready")]],
      [`PUT /sandboxes/${ID}/files`]: [[200, { ok: true }]],
      [`POST /sandboxes/${ID}/commands`]: [[200, { ok: true, exitCode: 0, timedOut: false }]],
    });
    await p.create({ boxId: "box-1", agentToken: TOKEN, replaces: "bx_oldoldol" });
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
      `PATCH /sandboxes/${ID}`,
      `POST /sandboxes/${ID}/stop`,
      `DELETE /sandboxes/${ID}`,
    ]);
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ ttlSeconds: 1800 });
    expect(calls.at(-1)?.headers.get("x-ascii-confirm-delete")).toBe(ID);
  });

  it("returns the hosted route with its token as a query secret, relayed to localhost", async () => {
    const { p, calls } = provider({
      [`POST /sandboxes/${ID}/host`]: [
        [200, { ok: true, url: "https://swift-otter-9021-4900.on.boat.dev?_token=route-secret" }],
      ],
    });
    expect(await p.endpoint({ boxId: "b", externalId: ID })).toEqual({
      url: "https://swift-otter-9021-4900.on.boat.dev",
      query: { _token: "route-secret" },
      workspaceRoot: "/home/user/workspace",
    });
    expect(calls[0]?.body).toEqual({ port: 4900, localhost: true });
  });

  it("reports start limits and billing as capacity, without leaking bodies", async () => {
    const { p } = provider({
      "POST /sandboxes": [[429, { ok: false, code: "rate_limited", message: "secret-ish" }]],
    });
    const err = await p.create({ boxId: "b", agentToken: TOKEN }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BoxUnavailable);
    expect((err as BoxUnavailable).reason).toBe("capacity");
    expect((err as Error).message).toBe("Boat create failed: 429 rate_limited");
  });

  it("maps size classes to Boat types on create and reports the size it got", async () => {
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

    for (const [size, over, want] of [
      ["small", {}, "small"],
      ["large", {}, "large"],
      // xlarge only when explicitly allowed by config.
      ["large", { largeType: "xlarge" }, "xlarge"],
      // The deprecated fixed type (BOAT_MACHINE_TYPE) wins over the class.
      ["small", { machineType: "default" }, "default"],
    ] as const) {
      const run = provider(routes, over);
      await run.p.create({ ...box, size });
      expect(run.calls[0]?.body).toMatchObject({ type: want });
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

  it("refuses ids that aren't Boat sandbox ids", async () => {
    const { p } = provider({});
    await expect(p.status({ boxId: "b", externalId: "../../me" })).rejects.toThrow(/sandbox id/);
  });
});

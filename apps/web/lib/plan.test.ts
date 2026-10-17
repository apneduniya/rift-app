import type { BoxEndpoint, Boxes } from "@rift/box-manager";
import { BoxUnavailable } from "@rift/box-manager";
import { describe, expect, it } from "vitest";
import { type PlanDeps, pollPlan, sendPlanCode, startPlanSignIn } from "./plan";

const endpoints: Record<string, BoxEndpoint> = {
  asha: {
    boxId: "box-home",
    url: "https://home-4900.on.example.dev",
    query: { _token: "route" },
    token: "home-token-0123456789abcdef",
    workspaceRoot: "/home/user/workspace",
  },
  zoe: {
    boxId: "box-zoe",
    url: "http://127.0.0.1:4911",
    token: "zoe-token-0123456789abcdef",
    workspaceRoot: "/w",
  },
};

function deps(signedIn: Record<string, boolean> = {}) {
  const calls: Array<{ url: URL; auth: string | null; body: unknown }> = [];
  const boxes = {
    forSignIn: async (userId: string) => {
      const e = endpoints[userId];
      if (!e) throw new BoxUnavailable("capacity", "no box");
      return e;
    },
  } as unknown as Boxes;
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      url,
      auth: new Headers(init?.headers).get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const account = url.searchParams.get("account") ?? "";
    const body =
      url.pathname === "/auth/status"
        ? { signedIn: signedIn[account] ?? false, planType: "max" }
        : url.pathname === "/auth/start"
          ? { url: "https://claude.ai/oauth/authorize?x=1" }
          : { ok: true };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const recorded: string[] = [];
  const d: PlanDeps = {
    boxes: () => boxes,
    record: async (userId, _p, planType) => {
      recorded.push(userId);
      return { kind: "connected", planType };
    },
    fetch: f,
  };
  return { d, calls, recorded };
}

describe("plan sign-in goes to the person's own household box (ADR-0016 §1a, §3)", () => {
  it("starts the CLI sign-in in the user's box, for their own account", async () => {
    const { d, calls } = deps();
    expect(await startPlanSignIn("asha", "claude", d)).toEqual({
      kind: "started",
      url: "https://claude.ai/oauth/authorize?x=1",
      userCode: null,
    });
    expect(calls.map((c) => `${c.url.origin}${c.url.pathname}`)).toEqual([
      "https://home-4900.on.example.dev/auth/status",
      "https://home-4900.on.example.dev/auth/start",
    ]);
    expect(calls[0]?.url.searchParams.get("_token")).toBe("route");
    expect(calls[0]?.url.searchParams.get("account")).toBe("asha");
    expect(calls[1]?.body).toEqual({ provider: "claude", account: "asha" });
    expect(calls.every((c) => c.auth === `Bearer ${endpoints["asha"]?.token}`)).toBe(true);
  });

  it("sends the pasted code and polls in that person's box only", async () => {
    const { d, calls, recorded } = deps({ zoe: true });
    expect(await sendPlanCode("zoe", "abcd-1234", d)).toBe(true);
    expect(calls[0]?.url.origin).toBe("http://127.0.0.1:4911");
    expect(calls[0]?.body).toEqual({ provider: "claude", account: "zoe", code: "abcd-1234" });
    expect(await pollPlan("zoe", "claude", d)).toEqual({ kind: "connected", planType: "max" });
    expect(recorded).toEqual(["zoe"]);
  });

  it("reports unavailable when the box can't be brought up", async () => {
    const { d } = deps();
    expect(await startPlanSignIn("nobody", "codex", d)).toEqual({ kind: "unavailable" });
    expect(await sendPlanCode("nobody", "abcd", d)).toBe(false);
  });
});

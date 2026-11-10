import { signConnectLink, uuidv7 } from "@rift/core";
import { createDatabase } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

/**
 * OT-011: a chat link connects only for the person it was made for. Opening `/c/<token>` starts
 * nothing (WhatsApp previews and forwards land on a confirm page first), and someone signed in to
 * the portal as another person is refused before Composio or the AI sign-in is asked.
 */
const KEY = "k".repeat(40);
const OWNER = "0190a000-0000-7000-8000-00000000000a";
const OTHER = "0190a000-0000-7000-8000-00000000000b";
const CONVO = "0190a000-0000-7000-8000-00000000000c";

const state = vi.hoisted(() => ({ viewer: null as string | null }));
const start = vi.hoisted(() =>
  vi.fn(async () => ({
    kind: "redirect" as const,
    url: "https://connect.example.dev/link/abc",
    externalAccountId: "ca_fake",
  })),
);
const plan = vi.hoisted(() => ({
  startPlanSignIn: vi.fn(async () => ({
    kind: "started" as const,
    url: "https://x",
    userCode: null,
  })),
  sendPlanCode: vi.fn(async () => true),
  pollPlan: vi.fn(async () => ({ kind: "pending" as const })),
}));

vi.mock("@/lib/config", () => ({
  config: () => ({ connectLinkKey: KEY, publicUrl: "https://portal.example.dev" }),
}));
vi.mock("@/lib/connector", () => ({ connector: () => ({ start }) }));
vi.mock("@/lib/db", () => ({ db: () => ({}) }));
vi.mock("@/lib/dal", () => ({ currentUserId: async () => state.viewer }));
vi.mock("@/lib/plan", () => plan);
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const { GET } = await import("../app/c/[token]/route");
const { reconnectStart, reconnectCode, reconnectStatus } = await import("../app/reconnect/actions");
const { continueConnect } = await import("../app/c/actions");
const { linkOwner } = await import("./chat-connect");

const link = (app: string) =>
  signConnectLink(
    { userId: OWNER, app, conversationId: CONVO, exp: Date.now() + 60_000, another: true },
    KEY,
  );
const open = (token: string) =>
  GET(new NextRequest(`https://portal.example.dev/c/${token}`), {
    params: Promise.resolve({ token }),
  });

/** Where Continue sends the browser (the mocked `redirect` throws "redirect:<to>"). */
const go = (token: unknown) =>
  continueConnect(token).then(
    () => "",
    (e: Error) => e.message,
  );

beforeEach(() => {
  state.viewer = null;
  vi.clearAllMocks();
});

describe("chat connect links (OT-011)", () => {
  it("opening the link starts no connection: it goes to the confirm page", async () => {
    const token = link("google-calendar");
    const res = await open(token);
    expect(start).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(`https://portal.example.dev/c/${token}/confirm`);
  });

  it("opening it signed in as someone else starts nothing either", async () => {
    state.viewer = OTHER;
    await open(link("google-calendar"));
    expect(start).not.toHaveBeenCalled();
  });
});

describe("Continue on the confirm page (OT-011)", () => {
  it("starts the sign-in for the person the link names, signed out or signed in as them", async () => {
    const token = link("google-calendar");
    expect(await go(token)).toBe("redirect:https://connect.example.dev/link/abc");
    state.viewer = OWNER;
    expect(await go(token)).toBe("redirect:https://connect.example.dev/link/abc");
    expect(start).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledWith(
      OWNER,
      "googlecalendar",
      `https://portal.example.dev/c/${token}/done`,
      { another: true },
    );
  });

  it("refuses someone signed in to the portal as another person", async () => {
    state.viewer = OTHER;
    expect(await go(link("google-calendar"))).toBe("redirect:/connected?state=not-yours");
    expect(start).not.toHaveBeenCalled();
  });

  it("refuses a forged, expired or missing token", async () => {
    expect(await go(`${link("google-calendar")}x`)).toBe("redirect:/connected?state=expired");
    expect(await go(undefined)).toBe("redirect:/connected?state=expired");
    expect(start).not.toHaveBeenCalled();
  });
});

describe("whose Otie the confirm page names (OT-011)", () => {
  const { db, pool } = createDatabase(inject("appUrl"));
  afterAll(() => pool.end());

  it("says only the first name and the last two digits of the verified WhatsApp number", async () => {
    const userId = await seedUser(inject("adminUrl"), "Priya Raman Iyer");
    await seed(inject("adminUrl"), [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), userId, `650000${Math.floor(Math.random() * 1e4)}42`],
      ],
    ]);
    expect(await linkOwner(db, userId)).toEqual({ firstName: "Priya", lastDigits: "42" });
    const unnamed = await seedUser(inject("adminUrl"), "");
    expect(await linkOwner(db, unnamed)).toEqual({ firstName: null, lastDigits: null });
  });
});

describe("reconnect links (OT-011)", () => {
  it("refuse someone signed in to the portal as another person", async () => {
    state.viewer = OTHER;
    const token = link("plan");
    expect(await reconnectStart(token, "claude")).toEqual({ kind: "unavailable" });
    expect(await reconnectCode(token, "code-1234")).toEqual({ ok: false });
    expect(await reconnectStatus(token, "claude")).toEqual({ kind: "unavailable" });
    expect(plan.startPlanSignIn).not.toHaveBeenCalled();
    expect(plan.sendPlanCode).not.toHaveBeenCalled();
    expect(plan.pollPlan).not.toHaveBeenCalled();
  });

  it("still work signed out, for the person the link names", async () => {
    const token = link("plan");
    expect((await reconnectStart(token, "claude")).kind).toBe("started");
    expect(plan.startPlanSignIn).toHaveBeenCalledWith(OWNER, "claude");
  });
});

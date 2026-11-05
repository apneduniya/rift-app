import type { LeavePreview } from "@rift/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { leaveScreen, removalPlanLoss } from "./leave-copy";

/**
 * Leaving the family on the portal (ADR-0021 as built): the confirm screen's words, the Server
 * Actions (public endpoints: signed out → sign-in, bad input refused before the database, every
 * rule left to the database), and the box clean-up after the response.
 */
const state = vi.hoisted(() => ({ userId: null as string | null }));
const family = vi.hoisted(() => ({
  leaveFamily: vi.fn(
    async () => ({ outcome: "left", boxId: "box-1" }) as { outcome: string; boxId: string | null },
  ),
  removeMember: vi.fn(async () => ({ ok: true, boxId: "box-1" })),
}));
const dal = vi.hoisted(() => ({ clearSessionCookie: vi.fn(async () => undefined) }));
const scheduled = vi.hoisted(() => [] as Array<() => Promise<void>>);
const box = vi.hoisted(() => ({ removeSignIns: vi.fn(async () => 1) }));

vi.mock("@/lib/dal", () => ({
  currentUserId: async () => state.userId,
  clearSessionCookie: dal.clearSessionCookie,
  requestIp: async () => "203.0.113.1",
}));
vi.mock("@/lib/db", () => ({ db: () => ({}) }));
vi.mock("@/lib/boxes", () => ({ boxes: () => box }));
vi.mock("next/server", () => ({ after: (fn: () => Promise<void>) => void scheduled.push(fn) }));
vi.mock("next/cache", () => ({ refresh: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/lib/family", async (orig) => ({
  ...(await orig<typeof import("./family")>()),
  ...family,
}));

const { leave } = await import("../app/settings/actions");
const { remove } = await import("../app/family/actions");
const { removeSignInsAfter } = await import("./leave");

const USER = "0190a000-0000-7000-8000-000000000001";
const CO = "0190a000-0000-7000-8000-0000000000c0";
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const redirected = async (run: Promise<unknown>) =>
  run.then(
    () => null,
    (e: unknown) => /^redirect:(.*)$/.exec((e as Error).message)?.[1] ?? null,
  );

beforeEach(() => {
  state.userId = USER;
  scheduled.length = 0;
  vi.clearAllMocks();
});

describe("the leave action", () => {
  it("sends a signed-out visitor to sign in, before anything else", async () => {
    state.userId = null;
    expect(await redirected(leave({ error: null }, form({})))).toBe("/signin");
    expect(family.leaveFamily).not.toHaveBeenCalled();
  });

  it("refuses a malformed admin choice before the database is asked", async () => {
    expect(await leave({ error: null }, form({ newAdmin: "not-a-uuid" }))).toEqual({
      error: "That didn't work. Refresh and try again.",
    });
    expect(family.leaveFamily).not.toHaveBeenCalled();
  });

  it("leaves, signs out, then removes the box sign-in after the response", async () => {
    expect(await redirected(leave({ error: null }, form({ newAdmin: CO })))).toBe("/left");
    expect(family.leaveFamily).toHaveBeenCalledWith({}, USER, CO);
    expect(dal.clearSessionCookie).toHaveBeenCalled();
    expect(box.removeSignIns).not.toHaveBeenCalled(); // not before the response
    await Promise.all(scheduled.map((fn) => fn()));
    expect(box.removeSignIns).toHaveBeenCalledWith("box-1");
  });

  it("sends nobody's admin choice when there is none, and says what to do when refused", async () => {
    family.leaveFamily.mockResolvedValueOnce({ outcome: "needs_new_admin", boxId: null });
    expect((await leave({ error: null }, form({ newAdmin: "" }))).error).toMatch(/changed/);
    expect(family.leaveFamily).toHaveBeenCalledWith({}, USER, null);
    family.leaveFamily.mockResolvedValueOnce({ outcome: "remove_members_first", boxId: null });
    expect((await leave({ error: null }, form({}))).error).toMatch(/Make someone a co-admin/);
    expect(dal.clearSessionCookie).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(0);
  });

  it("closing the family also signs out and lands on /left; no family at all goes home", async () => {
    family.leaveFamily.mockResolvedValueOnce({ outcome: "closed", boxId: null });
    expect(await redirected(leave({ error: null }, form({})))).toBe("/left");
    expect(scheduled).toHaveLength(0); // no box sign-in queued: nothing to schedule
    family.leaveFamily.mockResolvedValueOnce({ outcome: "not_member", boxId: null });
    expect(await redirected(leave({ error: null }, form({})))).toBe("/");
  });
});

describe("removing a member (the same path)", () => {
  it("removes the box sign-in after the response, too", async () => {
    expect(await remove(CO)).toBe(true);
    expect(family.removeMember).toHaveBeenCalledWith({}, USER, CO);
    await Promise.all(scheduled.map((fn) => fn()));
    expect(box.removeSignIns).toHaveBeenCalledWith("box-1");
    expect(await remove("nope")).toBe(false);
  });
});

describe("removeSignInsAfter", () => {
  it("does nothing without a box, and never throws when the box is down", async () => {
    removeSignInsAfter(null);
    expect(scheduled).toHaveLength(0);
    box.removeSignIns.mockRejectedValueOnce(new Error("down"));
    removeSignInsAfter("box-2");
    await expect(scheduled[0]?.()).resolves.toBeUndefined();
  });
});

const base: LeavePreview = {
  role: "child",
  familyName: "The Chauhans",
  canLeave: "yes",
  closes: false,
  others: 2,
  childProfiles: 0,
  coAdminMemberId: null,
  coAdminName: null,
  coAdmins: [],
  sharesPlan: false,
  relying: 0,
  myCalendarItems: 3,
  itemsIOwn: 1,
  mySchoolItems: 0,
};

describe("the confirm screen says exactly what happens", () => {
  it("a child or co-admin", () => {
    const s = leaveScreen(base);
    expect(s).toMatchObject({
      title: "Leave The Chauhans?",
      button: "Leave The Chauhans",
      newAdmin: null,
    });
    expect(s.points).toEqual([
      "Your accounts and connections stay yours. 3 items from your calendars leave the family's week.",
      "1 item you look after on other people's calendars go back to them.",
      "Your AI plan's sign-in is removed from the family's Otie. Connect it again in your new family.",
      "You're signed out. Next time you sign in, you start a family of your own.",
      "Otie tells you, and the family's owner, in your own chats.",
    ]);
  });

  it("a parent whose email fed the School page", () => {
    expect(leaveScreen({ ...base, role: "co_admin", mySchoolItems: 2 }).points).toContain(
      "2 school items from your email leave the School page.",
    );
    expect(leaveScreen({ ...base, role: "co_admin", mySchoolItems: 1 }).points).toContain(
      "1 school item from your email leaves the School page.",
    );
  });

  it("a parent sharing their plan says who loses it", () => {
    const s = leaveScreen({
      ...base,
      role: "co_admin",
      sharesPlan: true,
      relying: 2,
      itemsIOwn: 0,
    });
    expect(s.points).toContain(
      "Your AI plan stops being shared. 2 people without a plan of their own will need to connect one; Otie tells them.",
    );
  });

  it("the owner hands over to the co-admin in the same step", () => {
    const s = leaveScreen({
      ...base,
      role: "admin",
      canLeave: "hand_over",
      coAdminMemberId: "m-co",
      coAdminName: "Ravi",
    });
    expect(s).toMatchObject({
      lead: "You're the owner. Before you leave, Ravi becomes the owner.",
      button: "Make Ravi the owner and leave",
      newAdmin: "m-co",
    });
    expect(s.points[0]).toBe("Ravi becomes the owner of The Chauhans.");
    // With several co-admins (ADR-0035), the first is named and the owner can pick another.
    expect(
      leaveScreen({
        ...base,
        role: "admin",
        canLeave: "hand_over",
        coAdminMemberId: "m-co",
        coAdminName: "Ravi",
        coAdmins: [
          { id: "m-co", name: "Ravi" },
          { id: "m-co2", name: "Kabir" },
        ],
      }).points[0],
    ).toBe(
      "Ravi becomes the owner of The Chauhans. To pick another co-admin, make them the owner on Family and access first.",
    );
    expect(s.points.at(-1)).toBe(
      "Otie tells you, Ravi and the rest of the family in your own chats.",
    );
    expect(
      leaveScreen({
        ...base,
        role: "admin",
        canLeave: "hand_over",
        others: 1,
        coAdminMemberId: "m-co",
        coAdminName: "Ravi",
      }).points.at(-1),
    ).toBe("Otie tells you and Ravi in your own chats.");
  });

  it("the owner with others and no co-admin can't leave yet", () => {
    const s = leaveScreen({ ...base, role: "admin", canLeave: "remove_members_first" });
    expect(s.button).toBeNull();
    expect(s.points).toEqual([]);
    expect(s.lead).toMatch(/make someone a co-admin/);
  });

  it("the admin alone closes the family, child profiles included", () => {
    const s = leaveScreen({
      ...base,
      role: "admin",
      familyName: null,
      closes: true,
      others: 0,
      childProfiles: 2,
      myCalendarItems: 0,
      itemsIOwn: 0,
    });
    expect(s).toMatchObject({
      title: "Close your family and leave?",
      button: "Close the family and leave",
    });
    expect(s.points).toEqual(
      expect.arrayContaining([
        "your family closes: nobody else in it has an account.",
        "2 child profiles you manage are deleted.",
        "Invitations you haven't used stop working.",
        "Otie tells you in your chat.",
      ]),
    );
  });
});

describe("the remove confirm screen says who loses AI", () => {
  it("names you, and anyone else on the plan", () => {
    expect(removalPlanLoss({ name: "Ravi", planRelying: 0, iRelyOnPlan: false })).toBe("");
    expect(removalPlanLoss({ name: "Ravi", planRelying: 1, iRelyOnPlan: true })).toBe(
      " You use Ravi's AI plan, so you lose Otie's AI until you connect a plan of your own.",
    );
    expect(removalPlanLoss({ name: "Ravi", planRelying: 2, iRelyOnPlan: true })).toBe(
      " You and 1 other person use Ravi's AI plan, so each of you loses Otie's AI until you connect a plan of your own.",
    );
    expect(removalPlanLoss({ name: "Ravi", planRelying: 2, iRelyOnPlan: false })).toBe(
      " 2 people use Ravi's AI plan and lose Otie's AI until they connect a plan of their own.",
    );
  });
});

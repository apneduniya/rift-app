import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The new Server Actions are public endpoints (ADR-0011): signed out → sign-in; anything but a
 * well-formed id or answer → refused before the toolhost or the database is asked. The data
 * functions themselves are tested against Postgres in pages.test.ts and the toolhost's tests.
 */
const state = vi.hoisted(() => ({ userId: null as string | null }));
const toolhost = vi.hoisted(() => vi.fn(async () => ({ ok: true, message: "Done." })));
const settings = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const automations = vi.hoisted(() => ({
  setAutomationOn: vi.fn(async () => true),
  editAutomation: vi.fn(async () => true),
  removeAutomation: vi.fn(async () => true),
  addAutomation: vi.fn(async () => true),
}));

vi.mock("@/lib/dal", () => ({ currentUserId: async () => state.userId }));
vi.mock("@/lib/db", () => ({ db: () => ({}) }));
vi.mock("next/cache", () => ({ refresh: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/lib/portal-actions", () => ({ askToolhost: toolhost }));
vi.mock("@/lib/settings", () => ({ saveSettings: settings }));
vi.mock("@/lib/automations", async (orig) => ({
  ...(await orig<typeof import("./automations")>()),
  ...automations,
}));

const { answerApproval, undoAction } = await import("../app/approvals/actions");
const { updateSettings } = await import("../app/settings/actions");
const { toggleAutomation, editSchedule } = await import("../app/automations/actions");

const ID = "0190a000-0000-7000-8000-000000000002";
const USER = "0190a000-0000-7000-8000-000000000001";

beforeEach(() => {
  state.userId = USER;
  vi.clearAllMocks();
});

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe("approval and undo actions", () => {
  it("send only the signed-in person's id and the card's id and answer", async () => {
    expect(await answerApproval(ID, "yes")).toEqual({ ok: true, message: "Done." });
    expect(toolhost).toHaveBeenCalledWith(USER, { op: "approval", approvalId: ID, answer: "yes" });
    await undoAction(ID);
    expect(toolhost).toHaveBeenLastCalledWith(USER, { op: "undo", executionId: ID });
  });

  it("refuse bad input without asking the toolhost", async () => {
    expect((await answerApproval("not-a-uuid", "yes")).ok).toBe(false);
    expect((await answerApproval(ID, "maybe")).ok).toBe(false);
    expect((await undoAction({ id: ID })).ok).toBe(false);
    expect(toolhost).not.toHaveBeenCalled();
  });

  it("send signed-out people to sign in", async () => {
    state.userId = null;
    await expect(answerApproval(ID, "yes")).rejects.toThrow("redirect:/signin");
    await expect(undoAction(ID)).rejects.toThrow("redirect:/signin");
    expect(toolhost).not.toHaveBeenCalled();
  });
});

describe("settings and automations actions", () => {
  const good = {
    style: "warm",
    colour: "sky",
    dailySummary: "on",
    summaryAt: "18:00",
    summaryLevel: "less",
    quietStart: "",
    quietEnd: "",
  };

  it("validate every settings field before saving", async () => {
    expect(await updateSettings({ ok: false, error: null }, form(good))).toEqual({
      ok: true,
      error: null,
    });
    expect(settings).toHaveBeenCalledWith(expect.anything(), USER, {
      style: "warm",
      colour: "sky",
      dailySummary: true,
      summaryAt: "18:00",
      summaryLevel: "less",
      quietStart: null,
      quietEnd: null,
      emailBackup: false,
    });
    for (const bad of [{ summaryAt: "6pm" }, { colour: "black" }, { quietStart: "25:00" }]) {
      expect((await updateSettings({ ok: false, error: null }, form({ ...good, ...bad }))).ok).toBe(
        false,
      );
    }
    expect(settings).toHaveBeenCalledTimes(1);
  });

  it("accept only a routine id or the daily summary, and a real time", async () => {
    expect(await toggleAutomation("daily-summary", false)).toBe(true);
    expect(await toggleAutomation("morning-brief", false)).toBe(false);
    expect(await toggleAutomation(ID, "yes")).toBe(false);
    expect(automations.setAutomationOn).toHaveBeenCalledTimes(1);
    expect((await editSchedule({ ok: false, error: null }, form({ id: ID, at: "7pm" }))).ok).toBe(
      false,
    );
    expect(
      await editSchedule({ ok: false, error: null }, form({ id: ID, at: "19:00", day: "SU" })),
    ).toEqual({ ok: true, error: null });
    expect(automations.editAutomation).toHaveBeenCalledWith(
      expect.anything(),
      USER,
      ID,
      { at: "19:00", day: "SU" },
      expect.any(Date),
    );
  });
});

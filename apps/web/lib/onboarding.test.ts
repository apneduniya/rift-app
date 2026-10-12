import { findLinkCodes, uuidv7 } from "@rift/core";
import {
  createDatabase,
  hashCode,
  redeemLinkCode,
  resolveIdentity,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { appsFor, connectableApp } from "./apps";
import {
  cleanName,
  createSession,
  finishAppsStep,
  finishPlanStep,
  getProgress,
  issueWhatsAppCode,
  normalizeEmail,
  pathFor,
  recordConnectedPlan,
  revokeSession,
  recordAppConnection,
  syncAppStatuses,
  sessionUser,
  signIn,
  startEmailSignIn,
  verifyEmailCode,
  whatsAppLink,
  whatsAppMessage,
} from "./onboarding";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const KEY = "test-only-code-hash-key-0123456789abcdef";
let n = 0;

const googlePerson = () => ({
  provider: "google" as const,
  subject: `fake-${uuidv7()}`,
  email: `person${++n}@example.com`,
});

async function newUser(name = "Maya"): Promise<string> {
  return (await signIn(db, googlePerson(), name)).userId;
}

describe("step 1 — you", () => {
  it("cleans names and email addresses", () => {
    expect(cleanName("  Maya  Tan ")).toBe("Maya Tan");
    expect(cleanName("   ")).toBeNull();
    expect(cleanName("x".repeat(41))).toBeNull();
    expect(normalizeEmail(" Maya.Tan@Example.COM ")).toBe("maya.tan@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
  });

  it("Google sign-in creates an account once, then signs in to it", async () => {
    const person = googlePerson();
    const first = await signIn(db, person, "Maya");
    expect(first.kind).toBe("created");
    const p = await getProgress(db, first.userId);
    expect(p).toMatchObject({
      displayName: "Maya",
      status: "onboarding",
      step: "plan",
      email: person.email,
    });
    expect(pathFor(p!)).toBe("/onboarding/ai");
    expect(await signIn(db, person, "Someone else")).toEqual({
      kind: "existing",
      userId: first.userId,
    });
  });

  it("email sign-in works with the emailed code, once", async () => {
    const email = `wei${++n}@example.com`;
    const issued = await startEmailSignIn(db, email, KEY);
    expect(issued?.code).toMatch(/^\d{6}$/);
    expect(await verifyEmailCode(db, email, "000000x", KEY)).toBe(false);
    expect(await verifyEmailCode(db, `other${n}@example.com`, issued!.code, KEY)).toBe(false);
    expect(await verifyEmailCode(db, email, issued!.code, KEY)).toBe(true);
    expect(await verifyEmailCode(db, email, issued!.code, KEY)).toBe(false);

    const created = await signIn(db, { provider: "email", email }, "Wei");
    expect(created.kind).toBe("created");
    expect(await signIn(db, { provider: "email", email }, null)).toEqual({
      kind: "existing",
      userId: created.userId,
    });
  });

  it("sessions resolve until revoked", async () => {
    const userId = await newUser("Ravi");
    const token = await createSession(db, userId);
    expect(await sessionUser(db, token)).toBe(userId);
    expect(await sessionUser(db, "forged-token")).toBeNull();
    await revokeSession(db, token);
    expect(await sessionUser(db, token)).toBeNull();
  });
});

describe("step 2 — connect your AI", () => {
  it("needs at least one plan, refuses Free and Go, and allows both providers", async () => {
    const userId = await newUser();
    expect(await finishPlanStep(db, userId, false)).toBe(false);
    expect(await recordConnectedPlan(db, userId, "codex", "go")).toEqual({
      kind: "ineligible",
      planType: "go",
    });
    expect((await getProgress(db, userId))?.plans).toEqual([]);

    await recordConnectedPlan(db, userId, "claude", "max");
    await recordConnectedPlan(db, userId, "codex", "plus");
    await recordConnectedPlan(db, userId, "claude", "max"); // reconnect: still one row
    expect(await finishPlanStep(db, userId, true)).toBe(true);
    const p = await getProgress(db, userId);
    expect(p?.plans).toEqual([
      { provider: "claude", planType: "max", shared: true },
      { provider: "codex", planType: "plus", shared: true },
    ]);
    expect(p?.step).toBe("apps");
  });
});

describe("step 3 — apps (optional)", () => {
  it("records Composio connections without tokens, and their live status", async () => {
    const userId = await newUser();
    await recordConnectedPlan(db, userId, "claude", "pro");
    await finishPlanStep(db, userId, false);

    await recordAppConnection(db, userId, {
      toolkit: "googlecalendar",
      externalAccountId: "ca_cal_1",
      status: "ok",
    });
    await recordAppConnection(db, userId, {
      toolkit: "gmail",
      externalAccountId: "ca_gmail_1",
      status: "ok",
    });
    let p = await getProgress(db, userId);
    expect(p?.apps).toEqual({ googlecalendar: "ok", gmail: "ok" });

    const rows = await withUser(db, userId, (tx) =>
      tx.select().from(schema.connectedAccounts).where(eq(schema.connectedAccounts.userId, userId)),
    );
    expect(rows.every((r) => r.provider === "composio" && r.refreshTokenEnvelope === null)).toBe(
      true,
    );

    // Composio says Gmail needs signing in again; "pending" and unknown ids change nothing.
    await syncAppStatuses(
      db,
      userId,
      new Map([
        ["ca_gmail_1", { toolkit: "gmail", status: "needs_reauth" as const }],
        ["ca_cal_1", { toolkit: "googlecalendar", status: "pending" as const }],
        ["ca_other", { toolkit: "notion", status: "revoked" as const }],
      ]),
      new Set(["gmail", "googlecalendar", "notion"]),
    );
    p = await getProgress(db, userId);
    expect(p?.apps).toEqual({ googlecalendar: "ok", gmail: "needs_reauth" });

    // A connection that finished after the redirect is adopted, if its toolkit is in the catalog.
    await syncAppStatuses(
      db,
      userId,
      new Map([
        ["ca_todoist_late", { toolkit: "todoist", status: "ok" as const }],
        ["ca_github", { toolkit: "github", status: "ok" as const }],
      ]),
      new Set(["todoist"]),
    );
    p = await getProgress(db, userId);
    expect(p?.apps).toEqual({ googlecalendar: "ok", gmail: "needs_reauth", todoist: "ok" });

    // Reconnecting the same Composio account updates the row.
    await recordAppConnection(db, userId, {
      toolkit: "gmail",
      externalAccountId: "ca_gmail_1",
      status: "ok",
    });
    expect((await getProgress(db, userId))?.apps["gmail"]).toBe("ok");
    expect(p?.step).toBe("apps");
  });

  it("can be skipped", async () => {
    const userId = await newUser();
    await recordConnectedPlan(db, userId, "codex", "plus");
    await finishPlanStep(db, userId, false);
    await finishAppsStep(db, userId);
    const p = await getProgress(db, userId);
    expect(p).toMatchObject({ step: "whatsapp", apps: {} });
  });

  it("orders the catalog, with Outlook first for Outlook and Hotmail addresses", () => {
    expect(appsFor("maya@example.com").map((a) => a.id)).toEqual([
      "google-calendar",
      "gmail",
      "outlook",
      "notion",
      "todoist",
      "apple-calendar",
    ]);
    expect(appsFor("maya@hotmail.com")[0]?.id).toBe("outlook");
    expect(connectableApp("gmail")?.toolkit).toBe("gmail");
    expect(connectableApp("apple-calendar")).toBeNull();
    expect(connectableApp("unknown")).toBeNull();
  });
});

describe("step 4 — WhatsApp", () => {
  it("the code the person sends is what the gateway redeems, and that completes sign-up", async () => {
    const userId = await newUser();
    await recordConnectedPlan(db, userId, "claude", "max");
    await finishPlanStep(db, userId, false);
    await finishAppsStep(db, userId);

    const { code } = await issueWhatsAppCode(db, userId, KEY);
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    const [found] = findLinkCodes(whatsAppMessage(code));
    const phone = `+9997${Math.floor(Math.random() * 1e7)}`;
    const bound = await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: hashCode(found!, KEY),
        channel: "whatsapp",
        externalId: phone,
        identityId: uuidv7(),
      }),
    );
    expect(bound).toBe(userId);
    expect(await withSystem(db, (tx) => resolveIdentity(tx, "whatsapp", phone))).toBe(userId);
    const p = await getProgress(db, userId);
    expect(p).toMatchObject({ status: "active", step: null, whatsappLinked: true });
    expect(pathFor(p!)).toBe("/onboarding/done");
  });

  it("links use wa.me with the prefilled message, or the simulator in development", () => {
    const text = whatsAppMessage("K7QM-4F2X");
    expect(whatsAppLink({ riftNumber: "+999 0000 0000", text, simUrl: null })).toBe(
      "https://wa.me/99900000000?text=Hi%20Rift!%20My%20code%20is%20K7QM-4F2X",
    );
    expect(
      whatsAppLink({
        riftNumber: "+99900000000",
        text,
        simUrl: "http://localhost:4800",
        simName: "Maya",
      }),
    ).toBe("http://localhost:4800/?phone=99900000000&as=Maya&text=Hi+Rift%21+My+code+is+K7QM-4F2X");
    expect(whatsAppLink({ riftNumber: "+99900000000", simUrl: null })).toBe(
      "https://wa.me/99900000000",
    );
  });
});

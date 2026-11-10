import { findLinkCodes, uuidv7 } from "@rift/core";
import {
  choosePlanProvider,
  createDatabase,
  hashCode,
  redeemLinkCode,
  resolveIdentity,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { seed } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { appsFor, connectableApp } from "./apps";
import { setPlanSharing } from "./connections";
import {
  acceptInvite,
  askForNewInvite,
  cleanInviteToken,
  getFamily,
  inviteMember,
  inviteTokenHash,
  previewInvite,
  resendInvite,
  revokeInvite,
  saveProfile,
} from "./family";
import {
  allowAttempt,
  cleanName,
  createSession,
  describeSignIn,
  exportMyData,
  finishAccountsStep,
  finishFamilyStep,
  finishPlanStep,
  finishSimpleStep,
  getProgress,
  issueWhatsAppCode,
  mayConnectOwnPlan,
  knownAccount,
  normalizeEmail,
  pathFor,
  recordAppConnection,
  recordConnectedPlan,
  revokeSession,
  savePersonality,
  sessionUser,
  settleWhatsAppStep,
  signIn,
  startMyFamily,
  syncAppStatuses,
  whatsAppLink,
  whatsAppMessage,
} from "./onboarding";
import { getProfileView } from "./profile";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const KEY = "test-only-code-hash-key-0123456789abcdef";
let n = 0;

const person = (provider: "google" | "microsoft" = "google", emailVerified = true) => ({
  provider,
  subject: `fake-${uuidv7()}`,
  email: `person${++n}.${uuidv7().slice(-6)}@example.com`,
  emailVerified,
});

/** A new account that starts a family (Flow A sign-in). */
async function founder(name = "Maya"): Promise<string> {
  const { userId } = (await signIn(db, person(), name))!;
  await startMyFamily(db, userId);
  return userId;
}

/** Links a WhatsApp number the way the gateway does, then settles the step like the page. */
async function linkWhatsApp(userId: string): Promise<string> {
  const { code } = await issueWhatsAppCode(db, userId, KEY);
  const [found] = findLinkCodes(whatsAppMessage(code));
  const phone = `+9997${Math.floor(Math.random() * 1e7)}`;
  expect(
    await withSystem(db, (tx) =>
      redeemLinkCode(tx, {
        codeHash: hashCode(found ?? "", KEY),
        channel: "whatsapp",
        externalId: phone,
        identityId: uuidv7(),
      }),
    ),
  ).toBe(userId);
  expect(await settleWhatsAppStep(db, userId)).toEqual({ linked: true });
  return phone;
}

async function connectMail(userId: string): Promise<void> {
  await recordAppConnection(db, userId, {
    toolkit: "gmail",
    externalAccountId: `ca_${uuidv7()}`,
    status: "ok",
  });
}

describe("signing in (Google or Microsoft)", () => {
  it("cleans names and email addresses", () => {
    expect(cleanName("  Maya  Tan ")).toBe("Maya Tan");
    expect(cleanName("   ")).toBeNull();
    expect(cleanName("x".repeat(41))).toBeNull();
    expect(normalizeEmail(" Maya.Tan@Example.COM ")).toBe("maya.tan@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
  });

  it("creates an account once at the WhatsApp step, then signs in to it", async () => {
    const p1 = person("microsoft");
    const first = (await signIn(db, p1, "Maya"))!;
    expect(first.kind).toBe("created");
    const p = await getProgress(db, first.userId);
    expect(p).toMatchObject({ status: "onboarding", step: "whatsapp", email: p1.email });
    expect(pathFor(p!)).toBe("/start/whatsapp");
    expect(await signIn(db, p1, "Someone else")).toEqual({
      kind: "existing",
      userId: first.userId,
    });
    expect(await knownAccount(db, "microsoft", p1.subject)).toBe(true);
    expect(await knownAccount(db, "google", p1.subject)).toBe(false);
  });

  it("links Microsoft and Google only on a verified address", async () => {
    const google = person("google");
    const owner = (await signIn(db, google, "Maya"))!;
    const verified = await signIn(
      db,
      { ...person("microsoft"), email: google.email.toUpperCase() },
      null,
    );
    expect(verified).toEqual({ kind: "linked", userId: owner.userId });
    const unverified = (await signIn(
      db,
      { ...person("microsoft", false), email: google.email },
      null,
    ))!;
    expect(unverified.kind).toBe("created");
    expect(unverified.userId).not.toBe(owner.userId);
    const p = await getProgress(db, owner.userId);
    expect(describeSignIn(p?.signInMethods ?? [])).toBe(
      `You sign in with Google (${google.email}) or Microsoft (${google.email}).`,
    );
  });

  it("two sign-ins racing for the same person make one account", async () => {
    const email = `race.${uuidv7().slice(-10)}@example.com`;
    const results = await Promise.all([
      signIn(db, { ...person("google"), email }, "Maya"),
      signIn(db, { ...person("microsoft"), email }, "Maya"),
    ]);
    expect(new Set(results.map((r) => r?.userId)).size).toBe(1);
  });

  it("sessions resolve until revoked; sign out everywhere ends them all", async () => {
    const userId = await founder("Ravi");
    const phone = await createSession(db, userId);
    const laptop = await createSession(db, userId);
    expect(await sessionUser(db, phone)).toBe(userId);
    expect(await sessionUser(db, "forged-token")).toBeNull();
    expect(await revokeSession(db, laptop, "everywhere")).toBe(userId);
    expect(await sessionUser(db, phone)).toBeNull();
  });

  it("rate-limits sign-ins per IP", async () => {
    const ip = `198.51.100.${Math.floor(Math.random() * 250)}-${uuidv7()}`;
    const results: boolean[] = [];
    for (let i = 0; i < 31; i++) results.push(await allowAttempt(db, KEY, "oauthIp", ip));
    expect(results.slice(0, 30).every(Boolean)).toBe(true);
    expect(results[30]).toBe(false);
  });
});

describe("Flow A: the parent who starts the family", () => {
  it("goes WhatsApp → accounts → AI → profile → personality → family → school → done", async () => {
    const maya = await founder();
    let p = await getProgress(db, maya);
    expect(p?.role).toBe("admin");

    // WhatsApp: the page polls until the gateway has linked the number.
    expect(await settleWhatsAppStep(db, maya)).toEqual({ linked: false, failure: null });
    const phone = await linkWhatsApp(maya);
    expect(await withSystem(db, (tx) => resolveIdentity(tx, "whatsapp", phone))).toBe(maya);
    expect(pathFor((await getProgress(db, maya))!)).toBe("/start/accounts");

    // Accounts: at least one mail or calendar account.
    expect(await finishAccountsStep(db, maya)).toBe(false);
    await recordAppConnection(db, maya, {
      toolkit: "notion",
      externalAccountId: `ca_${uuidv7()}`,
      status: "ok",
    });
    expect(await finishAccountsStep(db, maya)).toBe(false);
    await connectMail(maya);
    expect(await finishAccountsStep(db, maya)).toBe(true);

    // AI: needs a plan; Free and Go are refused; a parent may share.
    expect(await finishPlanStep(db, maya, true)).toBe(false);
    expect(await recordConnectedPlan(db, maya, "codex", "go")).toEqual({
      kind: "ineligible",
      planType: "go",
    });
    await recordConnectedPlan(db, maya, "claude", "max");
    await recordConnectedPlan(db, maya, "claude", "max"); // reconnect: still one row
    expect(await finishPlanStep(db, maya, true)).toBe(true);
    p = await getProgress(db, maya);
    expect(p?.plans).toEqual([{ provider: "claude", planType: "max", shared: true }]);
    expect(p?.step).toBe("profile");

    await finishSimpleStep(db, maya, "profile");
    expect(await savePersonality(db, maya, { style: "study_buddy", colour: "coral" })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await savePersonality(db, maya, { style: "direct", colour: "coral" })).toEqual({
      ok: true,
    });
    expect((await getProgress(db, maya))?.step).toBe("family");
    await finishFamilyStep(db, maya, "The Chauhans");
    await finishSimpleStep(db, maya, "school");
    p = await getProgress(db, maya);
    expect(p).toMatchObject({ status: "active", step: null, whatsappLinked: true });
    expect(p?.member).toMatchObject({ householdName: "The Chauhans", colour: "coral" });
    expect(pathFor(p!)).toBe("/start/done");
  });

  it("can't skip ahead: a step only moves on from where the person is", async () => {
    const maya = await founder();
    await finishSimpleStep(db, maya, "school");
    await finishFamilyStep(db, maya, null);
    expect((await getProgress(db, maya))?.step).toBe("whatsapp");
  });
});

describe("Flows B and C: joining through an invite", () => {
  it("the co-admin joins the family and goes through the parent's steps plus sharing", async () => {
    const maya = await founder();
    const { token } = await inviteMember(db, maya, { role: "co_admin", name: "Arjun" });
    expect(cleanInviteToken(token)).toBe(token);
    expect(await previewInvite(db, token)).toMatchObject({
      inviterName: "Maya",
      inviteeName: "Arjun",
      role: "co_admin",
      status: "valid",
    });
    const arjun = (await signIn(db, person("microsoft"), "Arjun"))!.userId;
    expect(await acceptInvite(db, arjun, token)).toBe("joined");
    expect(await acceptInvite(db, arjun, token)).toBe("already_member");
    expect((await getProgress(db, arjun))?.role).toBe("co_admin");

    await linkWhatsApp(arjun);
    await connectMail(arjun);
    expect(await finishAccountsStep(db, arjun)).toBe(true);
    await recordConnectedPlan(db, arjun, "codex", "plus");
    expect(await finishPlanStep(db, arjun, false)).toBe(true);
    await finishSimpleStep(db, arjun, "profile");
    // Maya hasn't picked a colour here; Arjun picks one, and the same one is refused for her.
    expect((await savePersonality(db, arjun, { style: "warm", colour: "sky" })).ok).toBe(true);
    expect((await getProgress(db, arjun))?.step).toBe("sharing");
    await finishSimpleStep(db, arjun, "sharing");
    expect((await getProgress(db, arjun))?.status).toBe("active");

    await linkWhatsApp(maya);
    await connectMail(maya);
    await finishAccountsStep(db, maya);
    await recordConnectedPlan(db, maya, "claude", "max");
    await finishPlanStep(db, maya, false);
    await finishSimpleStep(db, maya, "profile");
    expect(await savePersonality(db, maya, { style: "direct", colour: "sky" })).toEqual({
      ok: false,
      error: "colour_taken",
    });
  });

  it("someone made a child mid-sign-up finishes from the step they're sent to (review bot on #38)", async () => {
    const maya = await founder();
    const { token } = await inviteMember(db, maya, { role: "co_admin", name: "Arjun" });
    const arjun = (await signIn(db, person(), "Arjun"))!.userId;
    expect(await acceptInvite(db, arjun, token)).toBe("joined");
    await linkWhatsApp(arjun);
    await connectMail(arjun);
    expect(await finishAccountsStep(db, arjun)).toBe(true);
    expect((await getProgress(db, arjun))?.step).toBe("ai");
    // Made a child (set_member_role): "ai" isn't a child's step, so the portal sends him on to
    // personality, and finishing it ends his sign-up instead of sending him back there.
    await seed(inject("adminUrl"), [
      ["update app.household_members set role = 'child' where user_id = $1", [arjun]],
    ]);
    const p = await getProgress(db, arjun);
    expect(p && pathFor(p)).toBe("/start/personality");
    expect((await savePersonality(db, arjun, { style: "playful", colour: "teal" })).ok).toBe(true);
    expect((await getProgress(db, arjun))?.status).toBe("active");
  });

  it("an invited adult or co-admin without a plan of their own goes on when a parent shares one (OT-057)", async () => {
    // Staging, 2026-11-09: the admin shared their plan, but the invited adult had neither Claude
    // nor ChatGPT and couldn't finish sign-up. ADR-0005: "A household member without their own
    // plan uses the household plan".
    const maya = await founder();
    await recordConnectedPlan(db, maya, "claude", "max");
    await withUser(db, maya, (tx) =>
      tx.update(schema.users).set({ onboardingStep: "ai" }).where(eq(schema.users.id, maya)),
    );
    expect(await finishPlanStep(db, maya, true)).toBe(true);

    for (const role of ["adult", "co_admin"] as const) {
      const { token } = await inviteMember(db, maya, { role, name: "Arjun" });
      const arjun = (await signIn(db, person(), "Arjun"))!.userId;
      expect(await acceptInvite(db, arjun, token)).toBe("joined");
      await linkWhatsApp(arjun);
      await connectMail(arjun);
      expect(await finishAccountsStep(db, arjun)).toBe(true);
      expect((await getProgress(db, arjun))?.step).toBe("ai");
      expect(await withUser(db, arjun, (tx) => choosePlanProvider(tx, arjun))).toBe("claude");
      const p = await getProgress(db, arjun);
      expect(p?.plans).toEqual([]);
      expect(p?.familyPlans).toEqual([{ provider: "claude", planType: "max" }]);
      expect(await finishPlanStep(db, arjun, false)).toBe(true);
      expect((await getProgress(db, arjun))?.step).toBe("profile");
      // The profile scan reads mail only on their own plan (ADR-0023): the step says so instead
      // of a spinner that never finishes (review bot on #67).
      const view = await getProfileView(db, arjun);
      expect(view.scan).toMatchObject({ status: "queued", needsOwnPlan: true });
      expect(view.moreToSuggest).toBe(false);
    }

    // Once the parent stops sharing, the next adult can't go on without a plan of their own.
    await withUser(db, maya, (tx) =>
      tx
        .update(schema.aiPlans)
        .set({ sharedWithHousehold: false })
        .where(eq(schema.aiPlans.ownerUserId, maya)),
    );
    const { token } = await inviteMember(db, maya, { role: "adult", name: "Leela" });
    const leela = (await signIn(db, person(), "Leela"))!.userId;
    expect(await acceptInvite(db, leela, token)).toBe("joined");
    await linkWhatsApp(leela);
    await connectMail(leela);
    expect(await finishAccountsStep(db, leela)).toBe(true);
    expect((await getProgress(db, leela))?.familyPlans).toEqual([]);
    expect(await finishPlanStep(db, leela, false)).toBe(false);
  });

  it("a child with a phone links WhatsApp, picks a style and is done; no plan of their own", async () => {
    const maya = await founder();
    await recordConnectedPlan(db, maya, "claude", "max");
    await withUser(db, maya, (tx) =>
      tx.update(schema.users).set({ onboardingStep: "ai" }).where(eq(schema.users.id, maya)),
    );
    expect(await finishPlanStep(db, maya, true)).toBe(true);

    const { token } = await inviteMember(db, maya, { role: "child", name: "Aarav" });
    const aarav = (await signIn(db, person(), "Aarav"))!.userId;
    expect(await acceptInvite(db, aarav, token)).toBe("joined");
    await linkWhatsApp(aarav);
    expect(pathFor((await getProgress(db, aarav))!)).toBe("/start/personality");
    expect((await savePersonality(db, aarav, { style: "study_buddy", colour: "gold" })).ok).toBe(
      true,
    );
    const p = await getProgress(db, aarav);
    expect(p).toMatchObject({ status: "active", step: null, role: "child", plans: [] });
    // The child sees the parent's shared plan (and can't share one).
    const visible = await withUser(db, aarav, (tx) => tx.select().from(schema.aiPlans));
    expect(visible).toHaveLength(1);
    expect(await withUser(db, aarav, (tx) => choosePlanProvider(tx, aarav))).toBe("claude");

    // Later he connects a plan of his own from Settings (ADR-0005: anyone who signs in may). It
    // goes first for his turns, and it is never shared.
    expect(mayConnectOwnPlan("child")).toBe(true);
    expect(mayConnectOwnPlan("child_profile")).toBe(false);
    expect(await recordConnectedPlan(db, aarav, "codex", "plus")).toMatchObject({
      kind: "connected",
    });
    const [own] = await withUser(db, aarav, (tx) =>
      tx.select().from(schema.aiPlans).where(eq(schema.aiPlans.ownerUserId, aarav)),
    );
    expect(own).toMatchObject({ provider: "codex", sharedWithHousehold: false });
    expect(await setPlanSharing(db, aarav, own?.id ?? "", true)).toBe(false);
    expect(await withUser(db, aarav, (tx) => choosePlanProvider(tx, aarav))).toBe("codex");
    // Maya's turns still run on her own plan; she never gets his.
    expect(await withUser(db, maya, (tx) => choosePlanProvider(tx, maya))).toBe("claude");
  });

  it("invites are single use, can be revoked and resent, and expired links ask the parent", async () => {
    const maya = await founder();
    const first = await inviteMember(db, maya, { role: "child", name: "Ethan" });
    expect(await revokeInvite(db, maya, first.id)).toBe(true);
    expect((await previewInvite(db, first.token))?.status).toBe("revoked");
    const again = await resendInvite(db, maya, first.id);
    expect(again).not.toBeNull();
    expect((await previewInvite(db, again!.token))?.status).toBe("valid");

    const someone = (await signIn(db, person(), "Ethan"))!.userId;
    expect(await acceptInvite(db, someone, first.token)).toBe("revoked");
    expect(await acceptInvite(db, someone, again!.token)).toBe("joined");
    const other = (await signIn(db, person(), "Other"))!.userId;
    expect(await acceptInvite(db, other, again!.token)).toBe("used");

    // E6: Maya has a WhatsApp chat; an expired invite asks her once.
    const late = await inviteMember(db, maya, { role: "child", name: "Mia" });
    await seed(inject("adminUrl"), [
      [
        "insert into app.conversations (id, channel, external_chat_id, user_id) values ($1, 'whatsapp', $2, $3)",
        [uuidv7(), `+9996${Math.floor(Math.random() * 1e7)}`, maya],
      ],
      [
        "update app.household_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where token_hash = $1",
        [inviteTokenHash(late.token)],
      ],
    ]);
    expect(await acceptInvite(db, other, late.token)).toBe("expired");
    expect(await askForNewInvite(db, late.token)).toBe(true);
    expect(await askForNewInvite(db, late.token)).toBe(false);
    const [queued] = await withUser(db, maya, (tx) => tx.select().from(schema.outboxMessages));
    expect(queued?.payload).toMatchObject({
      text: "Mia tried an invite that expired. Send a new link?",
    });
  });

  it("someone whose invite failed gets a family of their own, and a fresh invite still works", async () => {
    const maya = await founder();
    const late = await inviteMember(db, maya, { role: "co_admin", name: "Arjun" });
    await revokeInvite(db, maya, late.id);
    const arjun = (await signIn(db, person(), "Arjun"))!.userId;
    expect(await acceptInvite(db, arjun, late.token)).toBe("revoked");
    await startMyFamily(db, arjun); // what the sign-in callback does next
    expect((await getProgress(db, arjun))?.role).toBe("admin");
    const fresh = await inviteMember(db, maya, { role: "co_admin", name: "Arjun" });
    expect(await acceptInvite(db, arjun, fresh.token)).toBe("joined");
    expect((await getProgress(db, arjun))?.role).toBe("co_admin");
  });

  it("shows the family to its members, invites to the parents only", async () => {
    const maya = await founder();
    await saveProfile(db, maya, { name: "Ethan", age: 5, schoolLevel: "K2", colour: "teal" });
    const { token } = await inviteMember(db, maya, { role: "child", name: "Aarav" });
    await inviteMember(db, maya, { role: "co_admin", name: "Arjun" });
    const aarav = (await signIn(db, person(), "Aarav"))!.userId;
    await acceptInvite(db, aarav, token);

    const forMaya = await getFamily(db, maya);
    expect(forMaya?.members.map((m) => [m.name, m.role])).toEqual([
      ["Maya", "admin"],
      ["Ethan", "child_profile"],
      ["Aarav", "child"],
    ]);
    expect(forMaya?.invites.map((i) => [i.name, i.role, i.status])).toEqual([
      ["Arjun", "co_admin", "pending"],
    ]);
    const forAarav = await getFamily(db, aarav);
    expect(forAarav?.members).toHaveLength(3);
    expect(forAarav?.invites).toEqual([]);
  });
});

describe("apps through Composio", () => {
  it("records connections without tokens, and their live status", async () => {
    const userId = await founder();
    await recordAppConnection(db, userId, {
      toolkit: "gmail",
      externalAccountId: "ca_gmail_1",
      status: "ok",
    });
    const rows = await withUser(db, userId, (tx) =>
      tx.select().from(schema.connectedAccounts).where(eq(schema.connectedAccounts.userId, userId)),
    );
    expect(rows.every((r) => r.provider === "composio" && r.refreshTokenEnvelope === null)).toBe(
      true,
    );
    await syncAppStatuses(
      db,
      userId,
      new Map([
        ["ca_gmail_1", { toolkit: "gmail", status: "needs_reauth" as const }],
        ["ca_todoist_late", { toolkit: "todoist", status: "ok" as const }],
        ["ca_github", { toolkit: "github", status: "ok" as const }],
      ]),
      new Set(["gmail", "todoist"]),
    );
    expect((await getProgress(db, userId))?.apps).toEqual({
      gmail: "needs_reauth",
      todoist: "ok",
    });
  });

  it("orders the catalog, with Outlook first for Outlook and Hotmail addresses", () => {
    expect(appsFor("maya@hotmail.com")[0]?.id).toBe("outlook");
    expect(connectableApp("gmail")?.toolkit).toBe("gmail");
    expect(connectableApp("apple-calendar")).toBeNull();
  });
});

describe("the WhatsApp message", () => {
  it("is Otie's link message, on wa.me or the simulator in development", () => {
    const text = whatsAppMessage("K7QM-4F2X");
    expect(text).toBe("Hi Otie, link my family. Code OT-K7QM-4F2X");
    expect(whatsAppLink({ riftNumber: "+999 0000 0000", text, simUrl: null })).toBe(
      "https://wa.me/99900000000?text=Hi%20Otie%2C%20link%20my%20family.%20Code%20OT-K7QM-4F2X",
    );
    expect(
      whatsAppLink({
        riftNumber: "+99900000000",
        text,
        simUrl: "http://localhost:4800",
        simName: "Maya",
      }),
    ).toBe(
      "http://localhost:4800/?phone=99900000000&as=Maya&text=Hi+Otie%2C+link+my+family.+Code+OT-K7QM-4F2X",
    );
  });

  it("exports the family role with the account", async () => {
    const userId = await founder();
    const data = await exportMyData(db, userId);
    expect(data["family"]).toMatchObject({ role: "admin" });
  });
});

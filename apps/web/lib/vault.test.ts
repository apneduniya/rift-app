import { uuidv7 } from "@rift/core";
import { createDatabase, ensureMyHousehold, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { verifyFormToken } from "@rift/vault";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

const FORM_KEY = "f".repeat(32);
vi.mock("./config", () => ({
  config: () => ({ vault: { publicUrl: "https://vault.test", formKey: FORM_KEY } }),
}));
const { addLoginForm, loadCheck, loadVault, platformsFor } = await import("./vault");

/** The Vault's portal side (ADR-0025): parents only, and a form token the vault service accepts. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

let maya = "";
let kid = "";
let aarav = "";
let household = "";

beforeAll(async () => {
  maya = await seedUser(adminUrl, "Maya");
  kid = await seedUser(adminUrl, "Kid");
  household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  aarav = uuidv7();
  await seed(adminUrl, [
    [
      "insert into app.household_members (id, household_id, role, display_name) values ($1, $2, 'child_profile', 'Aarav')",
      [aarav, household],
    ],
    [
      "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'child')",
      [household, kid],
    ],
  ]);
});

describe("Vault on the portal", () => {
  it("signs a single-use form for a child's MIMS login that posts to the vault service", async () => {
    const form = await addLoginForm(db, maya, {
      memberId: aarav,
      platform: "mims",
      useBy: "parents",
      returnTo: "/start/school",
    });
    expect(form).toMatchObject({ ok: true, action: "https://vault.test/logins" });
    if (!form.ok) return;
    expect(await verifyFormToken(form.token, FORM_KEY)).toMatchObject({
      userId: maya,
      householdId: household,
      memberId: aarav,
      platform: "mims",
      origin: "https://vle.learning.moe.edu.sg",
      returnTo: "/start/school",
    });
  });

  it("binds another portal to its exact https address, and refuses the rest", async () => {
    const other = await addLoginForm(db, maya, {
      memberId: aarav,
      platform: "other",
      address: "portal.school.example/login?x=1",
      useBy: "me",
      returnTo: "/vault",
    });
    expect(other).toMatchObject({ ok: true, origin: "https://portal.school.example" });
    expect(
      await addLoginForm(db, maya, {
        memberId: aarav,
        platform: "other",
        address: "http://portal.school.example",
        useBy: "me",
        returnTo: "/vault",
      }),
    ).toMatchObject({ ok: false, reason: "address" });
    // Parents Gateway is a parent's own account, never a child's.
    expect(
      await addLoginForm(db, maya, {
        memberId: aarav,
        platform: "parents_gateway",
        useBy: "me",
        returnTo: "/vault",
      }),
    ).toMatchObject({ ok: false, reason: "platform" });
    expect(
      await addLoginForm(db, kid, {
        memberId: aarav,
        platform: "mims",
        useBy: "parents",
        returnTo: "/vault",
      }),
    ).toMatchObject({ ok: false, reason: "not_parent" });
  });

  it("shows children that the Vault exists, never what is in it", async () => {
    expect(await loadVault(db, kid)).toEqual({ kind: "child" });
    // An adult (ADR-0035) isn't a parent either: their own wording, nothing inside.
    const grown = await seedUser(adminUrl, "Kabir");
    await seed(adminUrl, [
      [
        "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'adult')",
        [household, grown],
      ],
    ]);
    expect(await loadVault(db, grown)).toEqual({ kind: "adult" });
    const page = await loadVault(db, maya);
    expect(page).toMatchObject({ kind: "parent", paused: false });
    if (page.kind === "parent") {
      const me = page.people.find((p) => p.member.isMe);
      expect(platformsFor(me!.member).map((p) => p.id)).toEqual(["parents_gateway", "other"]);
    }
  });

  it("shows a login check only to the parent who must do it", async () => {
    expect(await loadCheck(db, maya, uuidv7())).toEqual({ kind: "missing" });
  });
});

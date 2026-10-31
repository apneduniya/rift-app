import { createDatabase, ensureMyHousehold, myFamily, withUser } from "@rift/db";
import { seedUser } from "@rift/db/testing";
import { afterAll, describe, expect, inject, it } from "vitest";
import { saveDisplayName } from "./settings";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

describe("saveDisplayName (Your account)", () => {
  it("names a person who signed up without one, as the family sees them", async () => {
    const me = await seedUser(adminUrl, "");
    await withUser(db, me, (tx) => ensureMyHousehold(tx));
    const name = async () =>
      (await withUser(db, me, (tx) => myFamily(tx))).find((m) => m.userId === me)?.name;
    expect(await name()).toBe("");
    await saveDisplayName(db, me, "Asha Rao");
    expect(await name()).toBe("Asha Rao");
  });
});

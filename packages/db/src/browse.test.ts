import { uuidv7 } from "@rift/core";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import {
  browseSessionEnd,
  browseSessionStart,
  browseSessionsLost,
  browseSessionsSeen,
  browseSessionVm,
} from "./browse.js";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { ensureMyHousehold } from "./identity.js";
import { adminQuery } from "./testing.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

/** Browsing sessions for bookings (ADR-0033): who may start one, the family limit, the sweep. */
const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

async function family() {
  const maya = await seedUser(adminUrl, "Maya");
  const household = await withUser(db, maya, (tx) => ensureMyHousehold(tx));
  const ravi = await seedUser(adminUrl, "Ravi");
  const aarav = await seedUser(adminUrl, "Aarav");
  await seed(adminUrl, [
    [
      `insert into app.household_members (id, household_id, user_id, role)
       values ($1, $2, $3, 'co_admin'), ($4, $2, $5, 'child')`,
      [uuidv7(), household, ravi, uuidv7(), aarav],
    ],
  ]);
  return { maya, ravi, aarav, household };
}

const admin = <T>(text: string, values: unknown[]) => adminQuery<T>(adminUrl, text, values);

const start = (user: string, limit = 5, id = uuidv7()) =>
  withSystem(db, (tx) => browseSessionStart(tx, id, user, limit));

describe("browse sessions (ADR-0033)", () => {
  it("lets parents start sessions, not children, and counts each as a browser VM start", async () => {
    const f = await family();
    const id = uuidv7();
    expect(await start(f.maya, 5, id)).toBe("ok");
    expect(await start(f.ravi)).toBe("ok");
    expect(await start(f.aarav)).toBe("not_allowed");
    expect(await start(uuidv7())).toBe("not_allowed");
    const [vm] = await admin<{ purpose: string; reads: number; stopped_at: Date | null }>(
      `select v.purpose, v.reads, v.stopped_at from app.browse_sessions s
       join app.browser_vm_starts v on v.id = s.vm_start_id where s.id = $1`,
      [id],
    );
    expect(vm).toEqual({ purpose: "browse", reads: 0, stopped_at: null });
    await withSystem(db, (tx) => browseSessionEnd(tx, id));
    const [after] = await admin<{ rows: number; stopped: number }>(
      `select (select count(*)::int from app.browse_sessions where id = $1) as rows,
              (select count(*)::int from app.browser_vm_starts
               where household_id = $2 and purpose = 'browse' and stopped_at is not null) as stopped`,
      [id, f.household],
    );
    expect(after).toEqual({ rows: 0, stopped: 1 });
  });

  it("holds a family to its daily limit across both parents, and refuses a closed family", async () => {
    const f = await family();
    expect(await start(f.maya, 2)).toBe("ok");
    expect(await start(f.ravi, 2)).toBe("ok");
    expect(await start(f.maya, 2)).toBe("limit");
    await seed(adminUrl, [
      ["update app.households set closed_at = now() where id = $1", [f.household]],
    ]);
    expect(await start(f.maya, 10)).toBe("closed");
  });

  it("finds sessions nobody has seen, so their VMs are destroyed", async () => {
    const f = await family();
    const [held, lost] = [uuidv7(), uuidv7()];
    expect(await start(f.maya, 5, held)).toBe("ok");
    expect(await start(f.ravi, 5, lost)).toBe("ok");
    await withSystem(db, (tx) => browseSessionVm(tx, lost, "boat:bx_lost"));
    await seed(adminUrl, [
      [
        "update app.browse_sessions set seen_at = now() - interval '10 minutes' where id = any($1)",
        [[held, lost]],
      ],
    ]);
    await withSystem(db, (tx) => browseSessionsSeen(tx, [held]));
    const found = await withSystem(db, (tx) => browseSessionsLost(tx, 180));
    expect(found).toContainEqual({ id: lost, boxRef: "boat:bx_lost" });
    expect(found.map((s) => s.id)).not.toContain(held);
  });

  it("keeps the table system-only", async () => {
    const f = await family();
    expect(await start(f.maya)).toBe("ok");
    // No grant at all: the person can't even ask.
    expect(
      await pgErrorOf(
        withUser(db, f.maya, (tx) => tx.execute(sql`select count(*) from app.browse_sessions`)),
      ),
    ).toMatch(/permission denied/);
  });
});

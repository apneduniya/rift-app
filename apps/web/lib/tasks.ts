import "server-only";
import {
  addFamilyTask,
  type Database,
  type DutyArea,
  familyDuties,
  type FamilyTask,
  familyTasks,
  mailAlertsOn,
  myFamily,
  setFamilyDuty,
  setFamilyTaskDone,
  setMailAlerts,
  withUser,
} from "@rift/db";

/**
 * Family tasks on the portal (ADR-0034): the tasks the person may see (their own private ones,
 * and the family's if they are a parent or it is for them), who handles what, and their own mail
 * alerts switch. Everything goes through the `app_private` functions, which check who may see and
 * change what; nothing here decides that.
 */
export const DUTY_AREAS: ReadonlyArray<{ area: DutyArea; label: string; hint: string }> = [
  { area: "bills", label: "Bills", hint: "Bills, payments, renewals, tax, insurance" },
  { area: "school", label: "School", hint: "Forms, fees, deadlines" },
  { area: "health", label: "Health", hint: "Appointments, prescriptions" },
  { area: "travel", label: "Travel", hint: "Flights, bookings, visas" },
  { area: "home", label: "Home", hint: "Deliveries, repairs, the building" },
];

export interface TasksPage {
  open: FamilyTask[];
  done: FamilyTask[];
  duties: Partial<Record<DutyArea, string>>;
  /** Grown-ups who can handle an area (parents and adults), by user id. */
  adults: Array<{ userId: string; name: string }>;
  isParent: boolean;
  alertsOn: boolean;
}

export async function loadTasks(db: Database, userId: string): Promise<TasksPage> {
  return withUser(db, userId, async (tx) => {
    const [all, duties, family, alertsOn] = await Promise.all([
      familyTasks(tx, true),
      familyDuties(tx),
      myFamily(tx),
      mailAlertsOn(tx),
    ]);
    // Who can handle an area: parents and adults (ADR-0035), never a child.
    const adults = family
      .filter(
        (m) => m.userId && (m.role === "admin" || m.role === "co_admin" || m.role === "adult"),
      )
      .map((m) => ({ userId: m.userId as string, name: m.name }));
    const me = family.find((m) => m.userId === userId);
    return {
      open: all.filter((t) => !t.doneAt),
      done: all.filter((t) => t.doneAt),
      duties: Object.fromEntries(duties.map((d) => [d.area, d.userId])),
      adults,
      isParent: me?.role === "admin" || me?.role === "co_admin",
      alertsOn,
    };
  });
}

export const tickTask = (db: Database, userId: string, id: string, done: boolean) =>
  withUser(db, userId, (tx) => setFamilyTaskDone(tx, id, done));

export const addTask = (
  db: Database,
  userId: string,
  task: { title: string; due: string | null; private: boolean },
) => withUser(db, userId, (tx) => addFamilyTask(tx, task));

export const setDuty = (db: Database, userId: string, area: DutyArea, who: string | null) =>
  withUser(db, userId, (tx) => setFamilyDuty(tx, area, who));

export const setAlerts = (db: Database, userId: string, on: boolean) =>
  withUser(db, userId, (tx) => setMailAlerts(tx, on));

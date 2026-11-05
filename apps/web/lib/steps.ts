/**
 * The Otie sign-up steps per role (MVP scope Part 3, Flows A–C; ADR-0015 as built 2026-10-17).
 * One pure table, used for redirects, progress and every Server Action's step check, so a child
 * can never post to a parent's step.
 *
 * - Flow A, the parent who starts the family (admin): sign in → WhatsApp → accounts → AI plan →
 *   what Otie learned → personality → family → school logins → done.
 * - Flow B, a co-admin or an adult (ADR-0035): the same up to personality, then what the family
 *   sees from their accounts (sharing) → done. Only parents are offered to share their AI plan.
 * - Flow C, a child with a phone: sign in → WhatsApp → personality → done.
 * Children without a phone (Flow D) are profiles and never sign up.
 */
export type Step =
  "whatsapp" | "accounts" | "ai" | "profile" | "personality" | "sharing" | "family" | "school";

export type Role = "admin" | "co_admin" | "adult" | "child" | "child_profile";

const STEPS: Record<"admin" | "co_admin" | "adult" | "child", readonly Step[]> = {
  admin: ["whatsapp", "accounts", "ai", "profile", "personality", "family", "school"],
  co_admin: ["whatsapp", "accounts", "ai", "profile", "personality", "sharing"],
  adult: ["whatsapp", "accounts", "ai", "profile", "personality", "sharing"],
  child: ["whatsapp", "personality"],
};

/** The steps this person goes through. Someone not yet in a family starts one (admin). */
export function stepsFor(role: Role | null): readonly Step[] {
  if (role === "co_admin" || role === "adult" || role === "child") return STEPS[role];
  return STEPS.admin;
}

/** The step after `step` for this role, or null when sign-up is complete. */
export function nextStep(role: Role | null, step: Step): Step | null {
  const steps = stepsFor(role);
  const i = steps.indexOf(step);
  if (i < 0) return steps[0] ?? null;
  return steps[i + 1] ?? null;
}

/** Where a step lives. */
export const STEP_PATH: Record<Step, string> = {
  whatsapp: "/start/whatsapp",
  accounts: "/start/accounts",
  ai: "/start/ai",
  profile: "/start/profile",
  personality: "/start/personality",
  sharing: "/start/sharing",
  family: "/start/family",
  school: "/start/school",
};

export const DONE_PATH = "/start/done";

/**
 * Where this person belongs now. A saved step their role doesn't have (their role changed, or an
 * old account) resumes at the first step of their role that comes after it, else the first.
 */
export function pathFor(p: { status: string; step: Step | null; role: Role | null }): string {
  if (p.status !== "onboarding" || p.step === null) return DONE_PATH;
  const steps = stepsFor(p.role);
  if (steps.includes(p.step)) return STEP_PATH[p.step];
  const order = STEPS.admin.concat("sharing");
  const after = steps.find((s) => order.indexOf(s) > order.indexOf(p.step ?? "whatsapp"));
  return STEP_PATH[after ?? steps[0] ?? "whatsapp"];
}

/** Home, for people whose setup is done. */
export const HOME_PATH = "/home";

/**
 * Where signing in (or opening the portal signed in) lands: the step they are on while setting
 * up, Home once setup is done. `/start/done` ends sign-up; it is never a landing page (Adarsh,
 * 2026-10-18).
 */
export function landingPath(p: { status: string; step: Step | null; role: Role | null }): string {
  const path = pathFor(p);
  return path === DONE_PATH ? HOME_PATH : path;
}

/** The step a saved step resolves to for this role (see `pathFor`); null once done. */
export function currentStep(p: {
  status: string;
  step: Step | null;
  role: Role | null;
}): Step | "done" {
  const path = pathFor(p);
  const found = (Object.entries(STEP_PATH) as Array<[Step, string]>).find(([, v]) => v === path);
  return found ? found[0] : "done";
}

/**
 * "2 of 9": sign-in is step 1 and the first page (done) is the last. Someone signing in has no
 * role yet, so `/start` counts the steps of the parent who starts a family.
 */
export function stepNumber(
  role: Role | null,
  step: Step | "signin" | "done",
): { n: number; of: number } {
  const steps = stepsFor(role);
  const of = steps.length + 2;
  return { n: step === "signin" ? 1 : step === "done" ? of : steps.indexOf(step) + 2, of };
}

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";

// Explicit selection: a new browser spec must be assigned to a stack before CI can pass.
const suites = {
  visual: ["visual", "tasks", "family-roles", "responsive"],
  vault: ["vault", "portal", "onboarding", "linking", "profile", "school", "week"],
};
const selected = Object.values(suites)
  .flat()
  .map((name) => `${name}.spec.ts`);
assert.deepEqual(
  [...selected].toSorted(),
  readdirSync("apps/web/e2e")
    .filter((name) => name.endsWith(".spec.ts"))
    .toSorted(),
  "Assign every browser spec to exactly one full CI suite",
);
const suite = process.argv[2];
if (suite !== "--verify") {
  assert.ok(Object.hasOwn(suites, suite), `Unknown suite: ${suite}`);
  process.stdout.write(suites[suite].map((name) => `e2e/${name}.spec.ts`).join("\n") + "\n");
}

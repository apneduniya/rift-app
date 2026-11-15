import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const runner = path.resolve("scripts/ci/local.sh");
function run(
  t,
  { full = false, changed = "apps/worker/src/main.ts", fail = "", stale = false } = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "ci-regression-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(root, ".git"));
  const fake = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const cmd = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const root = process.env.TEST_ROOT;
fs.appendFileSync(root + '/commands.jsonl', JSON.stringify({cmd,args}) + '\\n');
if (cmd === 'node') {
  if (args[0] === '--test' || args[0] === 'scripts/ci/browser-suites.mjs') process.exit(0);
  const result = require('node:child_process').spawnSync(${JSON.stringify(process.execPath)}, args, {stdio:'inherit'});
  process.exit(result.status ?? 1);
}
if (cmd === 'git') {
  if (args[0] === 'merge-base' && args[1] === '--is-ancestor' && process.env.TEST_STALE === '1') process.exit(1);
  if (args.join(' ') === 'rev-parse --show-toplevel') process.stdout.write(process.env.TEST_REPO);
  else if (args.join(' ') === 'rev-parse --git-common-dir') process.stdout.write(root + '/.git');
  else if (args[0] === 'merge-base') process.stdout.write('b'.repeat(40));
  else if (args[0] === 'rev-parse') process.stdout.write('a'.repeat(40));
  else if (args[0] === 'diff') process.stdout.write(process.env.TEST_CHANGED + '\\0');
  else if (args[0] === 'worktree' && args[1] === 'add') fs.mkdirSync(args.at(-2), {recursive:true});
}
if (cmd === 'pnpm' && process.env.TEST_FAIL && args.includes(process.env.TEST_FAIL)) process.exit(1);
`;
  for (const cmd of ["git", "pnpm", "docker", "gh", "node"]) {
    writeFileSync(path.join(bin, cmd), fake, { mode: 0o755 });
  }
  const result = spawnSync("bash", [runner, "HEAD", ...(full ? ["--full"] : [])], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TEST_ROOT: root,
      TEST_REPO: process.cwd(),
      TEST_CHANGED: changed,
      TEST_FAIL: fail,
      TEST_STALE: stale ? "1" : "0",
      OTIE_CI_DIR: path.join(root, "work"),
      TMPDIR: root,
    },
  });
  const commands = readFileSync(path.join(root, "commands.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const states = commands
    .filter((c) => c.cmd === "gh" && c.args.includes("context=local/merge-gate"))
    .map((c) => c.args.find((a) => a.startsWith("state=")).slice(6));
  return { result, commands, states, root };
}

test("code changes cannot claim merge readiness after only quick checks", (t) => {
  const { result, states } = run(t);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(states.at(-1), "pending");
});
test("docs-only changes can pass without browser tests", (t) => {
  const { result, states } = run(t, { changed: "docs/engineering/workflow.md" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(states.at(-1), "success");
});
test("failed full checks fail the aggregate gate and the process", (t) => {
  const { result, states } = run(t, { full: true, fail: "test" });
  assert.equal(result.status, 1);
  assert.equal(states.at(-1), "failure");
});
test("a branch behind its base cannot pass the gate", (t) => {
  const { result, states } = run(t, { full: true, stale: true });
  assert.equal(result.status, 1);
  assert.equal(states.at(-1), "failure");
});
test("CI changes require full validation and successful runs save timings", (t) => {
  const { result, states, root } = run(t, { full: true, changed: "scripts/ci/local.sh" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(states.at(-1), "success");
  const report = JSON.parse(
    readFileSync(path.join(root, "work", "aaaaaaaaaaaa-logs", "timings.json")),
  );
  assert.ok(report.totalSeconds >= 0);
  for (const phase of ["queue", "checkout", "install", "lint", "validation"]) {
    assert.ok(
      report.measurements.some((m) => m.name === phase),
      phase,
    );
  }
});
test("every browser spec belongs to exactly one full CI suite", () => {
  execFileSync("node", ["scripts/ci/browser-suites.mjs", "--verify"]);
});

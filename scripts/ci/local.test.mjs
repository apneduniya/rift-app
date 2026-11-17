import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const runner = path.resolve("scripts/ci/local.sh");
function run(
  t,
  {
    full = false,
    changed = "apps/worker/src/main.ts",
    fail = "",
    stale = false,
    rename = false,
    editRunner = false,
    postFail = false,
    terminate = false,
    snapshotOverride = false,
  } = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "ci-regression-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(root, ".git"));
  let launchedRunner = runner;
  if (editRunner || snapshotOverride) {
    mkdirSync(path.join(root, "invoking"));
    launchedRunner = path.join(root, "invoking", "local.sh");
    copyFileSync(runner, launchedRunner);
    copyFileSync("scripts/ci/timing.mjs", path.join(root, "invoking", "timing.mjs"));
  }
  if (rename) {
    const repo = path.join(root, "rename");
    execFileSync("git", ["init", "--quiet", repo]);
    mkdirSync(path.join(repo, "scripts"));
    mkdirSync(path.join(repo, "docs"));
    writeFileSync(path.join(repo, "scripts", "sample.sh"), "exit 0\n");
    execFileSync("git", ["-C", repo, "add", "."]);
    execFileSync("git", [
      "-C",
      repo,
      "-c",
      "user.name=CI Fixture",
      "-c",
      "user.email=ci@example.com",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    ]);
    execFileSync("git", ["-C", repo, "mv", "scripts/sample.sh", "docs/sample.sh"]);
  }
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const fake = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const cmd = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const root = process.env.TEST_ROOT;
fs.appendFileSync(root + '/commands.jsonl', JSON.stringify({cmd,args,cwd:process.cwd()}) + '\\n');
if (cmd === 'node') {
  if (args[0] === '--test' || args[0] === 'scripts/ci/browser-suites.mjs') process.exit(0);
  const result = require('node:child_process').spawnSync(${JSON.stringify(process.execPath)}, args, {stdio:'inherit'});
  process.exit(result.status ?? 1);
}
if (cmd === 'git') {
  if (args[0] === 'diff' && process.env.TEST_RENAME === '1') {
    const output = require('node:child_process').execFileSync(${JSON.stringify(realGit)}, ['-C', root + '/rename', ...args.slice(0,-2), '--cached', 'HEAD']);
    process.stdout.write(output);
    process.exit(0);
  }
  if (args[0] === 'merge-base' && args[1] === '--is-ancestor' && process.env.TEST_STALE === '1') process.exit(1);
  if (args.join(' ') === 'rev-parse --show-toplevel') process.stdout.write(process.env.TEST_REPO);
  else if (args.join(' ') === 'rev-parse --git-common-dir') process.stdout.write(root + '/.git');
  else if (args[0] === 'merge-base') process.stdout.write('b'.repeat(40));
  else if (args[0] === 'rev-parse') process.stdout.write('a'.repeat(40));
  else if (args[0] === 'diff') process.stdout.write(process.env.TEST_CHANGED + '\\0');
  else if (args[0] === 'worktree' && args[1] === 'add') fs.mkdirSync(args.at(-2), {recursive:true});
}
if (cmd === 'gh' && args.includes('POST') && process.env.TEST_POST_FAIL === '1') process.exit(1);
if (cmd === 'pnpm' && process.env.TEST_FAIL && args.includes(process.env.TEST_FAIL)) process.exit(1);
if (cmd === 'pnpm' && args[0] === 'check:ci' && process.env.TEST_TERMINATE === '1') process.kill(Number(process.env.TEST_RUNNER_PID), 'SIGTERM');
if (cmd === 'pnpm' && args[0] === 'check:ci' && process.env.TEST_EDIT_RUNNER) {
  const file = process.env.TEST_EDIT_RUNNER;
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('final_state=success\\nif ', 'invalid )\\nif '));
}
`;
  for (const cmd of ["git", "pnpm", "docker", "gh", "node"]) {
    writeFileSync(path.join(bin, cmd), fake, { mode: 0o755 });
  }
  const result = spawnSync(
    "bash",
    [
      "-c",
      'export TEST_RUNNER_PID=$$; exec bash "$@"',
      "ci-test",
      launchedRunner,
      "HEAD",
      ...(full ? ["--full"] : []),
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        TEST_ROOT: root,
        TEST_REPO: process.cwd(),
        TEST_CHANGED: changed,
        TEST_FAIL: fail,
        TEST_STALE: stale ? "1" : "0",
        OTIE_CI_RUNNER_SNAPSHOT: snapshotOverride ? launchedRunner : "",
        TEST_TERMINATE: terminate ? "1" : "0",
        TEST_POST_FAIL: postFail ? "1" : "0",
        TEST_RENAME: rename ? "1" : "0",
        TEST_EDIT_RUNNER: editRunner ? launchedRunner : "",
        OTIE_CI_DIR: path.join(root, "work"),
        TMPDIR: root,
      },
    },
  );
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
test("moving executable code into docs still requires full validation", (t) => {
  const { result, states } = run(t, { rename: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(states.at(-1), "pending");
});
test("runner regressions execute from the PR checkout", (t) => {
  const { commands, root } = run(t);
  const invocation = commands.find((c) => c.cmd === "pnpm" && c.args[0] === "check:ci");
  assert.equal(invocation?.cwd, path.join(root, "work", "aaaaaaaaaaaa"));
});
test("runner stays immutable when the invoking checkout is edited during a run", (t) => {
  const { result, states } = run(t, { changed: "docs/engineering/workflow.md", editRunner: true });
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

test("status API failures still finalize timings and remove the checkout", (t) => {
  const { result, commands, root } = run(t, { postFail: true });
  assert.equal(result.status, 1);
  const report = JSON.parse(
    readFileSync(path.join(root, "work", "aaaaaaaaaaaa-logs", "timings.json")),
  );
  assert.equal(report.state, "error");
  assert.ok(report.totalSeconds >= 0);
  assert.ok(
    commands.some((c) => c.cmd === "git" && c.args.includes("-C") && c.args.includes("remove")),
  );
});
test("web build waits for typecheck before replacing generated Next types", () => {
  const graph = JSON.parse(
    execFileSync("pnpm", ["exec", "turbo", "run", "build", "--filter=@rift/web", "--dry=json"], {
      encoding: "utf8",
    }),
  );
  assert.ok(
    graph.tasks
      .find((t) => t.taskId === "@rift/web#build")
      .dependencies.includes("@rift/web#typecheck"),
  );
});

test("terminating only the runner preserves helpers through cleanup", (t) => {
  const { result, states, root } = run(t, { terminate: true });
  assert.equal(result.status, 130, result.stderr);
  assert.equal(states.at(-1), "error");
  const report = JSON.parse(
    readFileSync(path.join(root, "work", "aaaaaaaaaaaa-logs", "timings.json")),
  );
  assert.equal(report.state, "error");
  assert.ok(report.totalSeconds >= 0);
});

test("a snapshot override cannot delete the invoking source directory", (t) => {
  const { result, root } = run(t, { snapshotOverride: true, changed: "docs/README.md" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(path.join(root, "invoking", "local.sh")));
  assert.ok(existsSync(path.join(root, "invoking", "timing.mjs")));
});

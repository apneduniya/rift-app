import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [action, file, ...args] = process.argv.slice(2);
const save = (report) => writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
if (action === "init") {
  save({ sha: args[0], startedAt: Number(args[1]), measurements: [] });
} else {
  const report = JSON.parse(readFileSync(file, "utf8"));
  if (action === "run") {
    const [phase, name, command, ...commandArgs] = args;
    const start = Date.now();
    const result = spawnSync(command, commandArgs, { stdio: "inherit" });
    report.measurements.push({
      phase,
      name,
      seconds: (Date.now() - start) / 1000,
      state: result.status === 0 ? "success" : "failure",
    });
    save(report);
    process.exitCode = result.status ?? 1;
  } else if (action === "record") {
    report.measurements.push({ phase: args[0], name: args[1], seconds: Number(args[2]) });
    save(report);
  } else if (action === "finish") {
    report.totalSeconds = (Date.now() - report.startedAt) / 1000;
    report.state = args[0];
    save(report);
    process.stdout.write(
      `  Total: ${report.totalSeconds.toFixed(1)}s (including setup and waiting)\n`,
    );
  } else throw new Error(`Unknown timing action: ${action}`);
}

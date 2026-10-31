/**
 * Builds the Boat browser VM template (ADR-0025): a fresh `small` sandbox, the runner bundle and
 * bootstrap.sh copied in, the bootstrap run, then saved as a named snapshot. Optionally also saves
 * a dev-check copy that accepts fake-portal origins (BROWSER_DEV_ORIGINS_ALLOWED=1) for a live
 * check against apps/school-sim, and smoke-tests a VM deployed from the template. The build
 * sandbox and smoke VM are always deleted. Never prints BOAT_API_KEY.
 *
 *   pnpm --filter @rift/browser-runner deploy --prod --legacy /tmp/otie-browser   (then tar, see runbook)
 *   BOAT_API_KEY=… tsx apps/browser/deploy/boat/build-template.ts --name otie-browser-v1 [--devcheck otie-browser-devcheck] [--smoke]
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const API = (process.env["BOAT_API_BASE"] ?? "https://boat.dev/api/v1").replace(/\/+$/, "");
const KEY = process.env["BOAT_API_KEY"];
if (!KEY) throw new Error("BOAT_API_KEY is not set");
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const NAME = opt("--name") ?? "otie-browser-v1";
const DEVCHECK = opt("--devcheck");
const SMOKE = args.includes("--smoke");
const BUNDLE = opt("--bundle") ?? "/tmp/otie-browser.tgz";
const BOOTSTRAP = fileURLToPath(new URL("./bootstrap.sh", import.meta.url));
const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${KEY}`,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(620_000),
  });
  const text = await r.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!r.ok)
    throw new Error(
      `${method} ${path.replace(/bx_[a-z0-9]+/, "bx_…")}: ${r.status} ${String(json["code"] ?? "")}`,
    );
  return json;
}

const sandboxOf = (j: Record<string, unknown>) => j["sandbox"] as { id: string; state: string };

async function waitReady(id: string): Promise<number> {
  const t0 = Date.now();
  for (;;) {
    const s = sandboxOf(await call("GET", `/sandboxes/${id}`));
    if (["ready", "idle", "running"].includes(s.state)) return Date.now() - t0;
    if (["error", "archived"].includes(s.state)) throw new Error(`sandbox ${s.state}`);
    await sleep(1000);
  }
}

async function run(id: string, command: string, timeoutSeconds = 120) {
  const r = await call("POST", `/sandboxes/${id}/commands`, { command, timeoutSeconds });
  return {
    exitCode: r["exitCode"] as number | null,
    stdout: String(r["stdout"] ?? ""),
    stderr: String(r["stderr"] ?? ""),
  };
}

/** Uploads a file in base64 chunks (the files API takes 5 MiB at most) and joins them. */
async function upload(id: string, path: string, data: Buffer) {
  const chunk = 3 * 1024 * 1024;
  const parts: string[] = [];
  for (let i = 0; i * chunk < data.length; i++) {
    const part = `${path}.part${i}`;
    await call("PUT", `/sandboxes/${id}/files`, {
      path: part,
      content: data.subarray(i * chunk, (i + 1) * chunk).toString("base64"),
      encoding: "base64",
    });
    parts.push(part);
  }
  const r = await run(
    id,
    `cat ${parts.join(" ")} > ${path} && rm -f ${parts.join(" ")} && sha256sum ${path}`,
  );
  if (r.exitCode !== 0) throw new Error("upload join failed");
}

async function create(body: Record<string, unknown>): Promise<string> {
  const j = await call("POST", "/sandboxes", body, { "idempotency-key": randomUUID() });
  return sandboxOf(j).id;
}

async function del(id: string) {
  await call("DELETE", `/sandboxes/${id}`, undefined, { "x-ascii-confirm-delete": id }).catch((e) =>
    log(`delete failed: ${String(e)}`),
  );
}

async function save(id: string, name: string) {
  await call("POST", "/named-snapshots", { sandboxId: id, name });
  for (;;) {
    const s = await call("GET", `/named-snapshots/${name}`);
    const status = String((s["snapshot"] as Record<string, unknown> | undefined)?.["status"] ?? "");
    if (status === "ready") return;
    if (status === "failed" || status === "error") throw new Error(`snapshot ${status}`);
    await sleep(2000);
  }
}

async function smoke(template: string) {
  log(`smoke: deploying a small VM from ${template}`);
  const t0 = Date.now();
  const id = await create({
    from: template,
    type: "small",
    ttlSeconds: 900,
    noEnv: true,
    monitoring: false,
  });
  try {
    await waitReady(id);
    const ready = Date.now() - t0;
    const token = randomBytes(32).toString("hex");
    await call("PUT", `/sandboxes/${id}/files`, {
      path: "/tmp/rift-box-token.env",
      content: `BOX_AGENT_TOKEN=${token}\n`,
      encoding: "utf8",
    });
    const inst = await run(id, "sudo /opt/rift/bin/rift-install-token /tmp/rift-box-token.env", 60);
    if (inst.exitCode !== 0) {
      const why = await run(
        id,
        "sudo systemctl status rift-browser --no-pager -l | tail -20; sudo journalctl -u rift-browser --no-pager -n 30",
        30,
      );
      log(`smoke: token install failed: ${inst.stderr.trim()}\n${why.stdout}`);
      throw new Error("token install failed");
    }
    let healthy = false;
    for (let i = 0; i < 60 && !healthy; i++) {
      const h = await run(
        id,
        `curl -sf -H 'x-rift-box-token: ${token}' http://127.0.0.1:4900/health`,
        10,
      );
      healthy = h.exitCode === 0;
      if (!healthy) await sleep(1000);
    }
    const up = Date.now() - t0;
    // Egress for rift is closed until a read opens it.
    const denied = await run(
      id,
      "sudo -u rift curl -s -o /dev/null -m 5 https://example.com; echo $?",
      30,
    );
    // A browsing session (ADR-0033) opens public http(s), never link-local or private ranges,
    // and its browser loads a real page.
    const sid = randomUUID();
    const auth = `-H 'x-rift-box-token: ${token}' -H 'content-type: application/json'`;
    await run(id, `curl -sf -X POST ${auth} http://127.0.0.1:4900/browse/${sid}`, 60);
    const web = await run(
      id,
      "sudo -u rift curl -s -o /dev/null -m 8 https://example.com; echo $?; sudo -u rift curl -s -o /dev/null -m 5 http://169.254.169.254/; echo $?; sudo -u rift curl -s -o /dev/null -m 5 http://10.0.0.1/; echo $?",
      60,
    );
    const [webOpen, metadata, privateNet] = web.stdout.trim().split("\n");
    const page = await run(
      id,
      `curl -s -X POST ${auth} -d '{"op":"open","url":"https://example.com/"}' http://127.0.0.1:4900/browse/${sid}/steps`,
      90,
    );
    const opened = /"title":"Example Domain"/.test(page.stdout);
    await run(id, `curl -s -X DELETE ${auth} http://127.0.0.1:4900/browse/${sid}`, 30);
    log(
      `smoke: browse egress example.com exit ${webOpen}, metadata exit ${metadata}, 10.0.0.1 exit ${privateNet}; page opened ${opened}`,
    );
    if (webOpen !== "0" || metadata === "0" || privateNet === "0" || !opened)
      throw new Error("browse session check failed");
    const chromium = await run(id, "ls /opt/rift/browsers", 30);
    const user = await run(id, "ps -o user= -C node | sort -u", 30);
    log(
      `smoke: ready ${ready} ms, runner healthy ${healthy} at ${up} ms; rift egress to example.com exit ${denied.stdout.trim()}; browsers: ${chromium.stdout.trim().replace(/\n/g, " ")}; node runs as ${user.stdout.trim().replace(/\n/g, " ")}`,
    );
    if (!healthy) throw new Error("runner not healthy");
  } finally {
    await del(id);
    log("smoke: VM deleted");
  }
}

if (args.includes("--smoke-only")) {
  await smoke(NAME);
  process.exit(0);
}
const bundle = readFileSync(BUNDLE);
const bootstrap = readFileSync(BOOTSTRAP);
log(`build: ${NAME} (bundle ${bundle.length} bytes)`);
const id = await create({ type: "small", ttlSeconds: 3600, noEnv: true, monitoring: false });
try {
  log(`build: sandbox up in ${await waitReady(id)} ms`);
  await upload(id, "/tmp/otie-browser.tgz", bundle);
  await upload(id, "/tmp/bootstrap.sh", bootstrap);
  const t0 = Date.now();
  await run(
    id,
    "nohup bash -c 'bash /tmp/bootstrap.sh > /tmp/bs.log 2>&1; echo $? > /tmp/bs.rc' >/dev/null 2>&1 &",
    30,
  );
  for (;;) {
    await sleep(10_000);
    const rc = await run(id, "cat /tmp/bs.rc 2>/dev/null || echo running", 30);
    if (rc.stdout.trim() !== "running") {
      const tail = await run(id, "tail -5 /tmp/bs.log", 30);
      log(
        `build: bootstrap exit ${rc.stdout.trim()} after ${Math.round((Date.now() - t0) / 1000)} s: ${tail.stdout.trim().split("\n").at(-1)}`,
      );
      if (rc.stdout.trim() !== "0") {
        log((await run(id, "tail -40 /tmp/bs.log", 30)).stdout);
        throw new Error("bootstrap failed");
      }
      break;
    }
  }
  await run(
    id,
    "sudo rm -f /etc/rift/box.env /tmp/otie-browser.tgz /tmp/bootstrap.sh /tmp/bs.log /tmp/bs.rc",
    30,
  );
  await save(id, NAME);
  log(`build: saved ${NAME}`);
  if (DEVCHECK) {
    // Dev-check copy only: accepts fake-portal origins. Deleted after the live check.
    await run(
      id,
      "sudo mkdir -p /etc/systemd/system/rift-browser.service.d && printf '[Service]\\nEnvironment=BROWSER_DEV_ORIGINS_ALLOWED=1\\n' | sudo tee /etc/systemd/system/rift-browser.service.d/devcheck.conf >/dev/null",
      30,
    );
    await save(id, DEVCHECK);
    log(`build: saved ${DEVCHECK} (dev check only)`);
  }
} finally {
  await del(id);
  log("build: build sandbox deleted");
}
if (SMOKE) await smoke(NAME);

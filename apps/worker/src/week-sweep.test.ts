import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { uuidv7 } from "@rift/core";
import { verifyServiceToken } from "@rift/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobsUrlFrom, runJob } from "./week-sweep.js";

const KEY = "test-only-turn-token-key-0123456789";
const seen: unknown[] = [];
const server = createServer((req, res) => {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
  verifyServiceToken(token, KEY).then(
    (job) => {
      seen.push(job);
      res.writeHead(200, { "content-type": "application/json" }).end('{"accounts":2}');
    },
    () => res.writeHead(401).end(),
  );
});
let url = "";

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jobs`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("week sweep jobs", () => {
  it("finds the jobs endpoint next to the MCP one", () => {
    expect(jobsUrlFrom("http://127.0.0.1:4700/mcp")).toBe("http://127.0.0.1:4700/jobs");
  });

  it("sends each job with a signed service token, and fails loudly when refused", async () => {
    const job = { job: "week_refresh" as const, householdId: uuidv7() };
    const deps = { db: undefined as never, jobsUrl: url, key: KEY };
    expect(await runJob(job, deps)).toEqual({ accounts: 2 });
    expect(seen).toEqual([job]);
    await expect(runJob(job, { ...deps, key: "x".repeat(40) })).rejects.toThrow(/401/);
  });
});

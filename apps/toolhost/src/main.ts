import { createDatabase } from "@rift/db";
import { v1Tools } from "@rift/tools";
import { createToolhost } from "./server.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const { db } = createDatabase(required("DATABASE_URL"));
const port = Number(process.env["PORT"] ?? 4700);
createToolhost({
  db,
  turnTokenKey: required("TURN_TOKEN_KEY"),
  tools: v1Tools(),
  ...(process.env["PAGE_BASE_URL"] ? { pageBaseUrl: process.env["PAGE_BASE_URL"] } : {}),
}).listen(port, () => {
  process.stdout.write(`toolhost listening on :${port}\n`);
});

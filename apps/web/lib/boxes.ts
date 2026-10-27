import "server-only";
import type { Boxes } from "@rift/box-manager";
import { boxesFromEnv } from "@rift/box-runtime";
import { kmsOptions } from "./aws";
import { db } from "./db";

/**
 * The household boxes, from BOX_MODE (shared / local / boat) and its settings. One per server
 * process, kept on globalThis so dev hot reloads reuse it. Server-side only: box and provider
 * secrets never reach a Client Component.
 */
const g = globalThis as typeof globalThis & { riftBoxes?: Boxes };

export function boxes(): Boxes {
  g.riftBoxes ??= boxesFromEnv(db(), process.env, kmsOptions());
  return g.riftBoxes;
}

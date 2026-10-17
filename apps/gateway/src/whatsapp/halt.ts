import type { KeyValueStore } from "@rift/channels";
import { z } from "zod";

/**
 * Stored next to the number's auth state (never a Baileys key: those are `creds` and `keys/…`).
 * While it is there, no gateway connects, so a restart after 401/403/440 does not keep knocking on
 * WhatsApp. `wa:pair` and `wa:unpair` clear it with the rest of the store; `wa:resume` clears
 * only it.
 */
export const HALT_KEY = "rift/halt";

export type HaltStatus = "logged_out" | "replaced" | "forbidden";

const haltSchema = z.object({
  status: z.enum(["logged_out", "replaced", "forbidden"]),
  code: z.number().int().optional(),
  at: z.string(),
});
export type HaltRecord = z.infer<typeof haltSchema>;

export async function readHalt(store: KeyValueStore): Promise<HaltRecord | null> {
  const raw = await store.get(HALT_KEY);
  if (raw === null) return null;
  try {
    return haltSchema.parse(JSON.parse(raw));
  } catch {
    // Unreadable but present still means "stop": a human clears it.
    return { status: "forbidden", at: "unknown" };
  }
}

export async function writeHalt(
  store: KeyValueStore,
  status: HaltStatus,
  code: number | undefined,
  now = new Date(),
): Promise<void> {
  const record: HaltRecord = {
    status,
    ...(code === undefined ? {} : { code }),
    at: now.toISOString(),
  };
  await store.set({ [HALT_KEY]: JSON.stringify(record) });
}

const CLI = "pnpm --filter @rift/gateway";

/** What happened and the one thing to do next, for the gateway log. No ids or numbers. */
export function haltMessage(halt: HaltRecord): string {
  const since = `since ${halt.at}`;
  switch (halt.status) {
    case "logged_out":
      return (
        `whatsapp: HALTED (401 logged out, ${since}): the device was unlinked on the phone. ` +
        `Not reconnecting, even after a restart. Re-pair: \`${CLI} wa:unpair\`, then ` +
        `\`${CLI} wa:pair -- --qr\`; this gateway picks the new pairing up by itself.`
      );
    case "replaced":
      return (
        `whatsapp: HALTED (440 connection replaced, ${since}): another session took over this ` +
        "number. Not reconnecting, even after a restart. Make sure no other gateway or test " +
        `harness uses the number, then \`${CLI} wa:resume\`.`
      );
    case "forbidden":
      return (
        `whatsapp: HALTED (403 forbidden, ${since}): WhatsApp refused the connection; the number ` +
        "may be restricted or banned. Not reconnecting, even after a restart. Check the phone " +
        `first; then \`${CLI} wa:resume\`, or re-pair with wa:unpair and wa:pair.`
      );
  }
}

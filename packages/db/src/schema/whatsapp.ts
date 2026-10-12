import { integer, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { app } from "./common.js";

/**
 * Baileys auth state for each Rift WhatsApp number (ADR-0002 §2): the creds and every Signal key,
 * one row per key. `value_ct` is an `@rift/crypto` envelope (ADR-0007) bound to the shard and key;
 * plaintext exists only in the gateway's memory. System-only: RLS is forced with no policies and
 * the app role has no table grants, so it is reached only through the `wa_auth_*` functions.
 */
export const waAuth = app
  .table(
    "wa_auth",
    {
      shard: integer("shard").notNull(),
      key: text("key").notNull(),
      valueCt: text("value_ct").notNull(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.shard, t.key] })],
  )
  .enableRLS();

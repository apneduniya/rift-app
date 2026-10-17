import { CapabilitySchema } from "@rift/policy";
import { z } from "zod";

/**
 * A routine template (updates-and-pages §3.2): product code, reviewed and versioned like a skill.
 * A routine is the user's copy of one. Templates are typed objects here rather than YAML files so
 * CI checks them with the compiler as well as zod.
 */
export const TemplateSchema = z.strictObject({
  slug: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  version: z.number().int().positive(),
  /** User-facing name (naming.md). */
  name: z.string().min(1).max(60),
  summary: z.string().min(1).max(140),
  /** Default schedule: RRULE subset + local "HH:mm". */
  trigger: z.strictObject({
    rrule: z.string().startsWith("FREQ="),
    at: z.string().regex(/^\d{2}:\d{2}$/),
  }),
  /** Deliver late until this local time, then skip (replaces DBOS backfill). */
  sendLateUntil: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  /** Stay silent when there's nothing to report (watchers); briefs still say "nothing today". */
  quietIfEmpty: z.boolean(),
  defaultMode: z.enum(["do_it", "draft_for_me", "just_tell_me"]),
  /** Capability manifest (ADR-0010 §0 vocabulary). Only the user is a recipient in v1 templates. */
  manifest: z.strictObject({
    capabilities: z.array(CapabilitySchema).min(1),
    recipients: z.array(z.string()).max(0),
  }),
  /** Connections the routine needs; missing ones end the run as `blocked` with a link. */
  needs: z.array(z.enum(["calendar", "mail"])),
  output: z.strictObject({
    sections: z
      .array(
        z.strictObject({
          key: z.string().min(1).max(30),
          title: z.string().min(1).max(60),
          maxItems: z.number().int().min(1).max(12),
          required: z.boolean().optional(),
        }),
      )
      .min(1),
    whatsappMaxLines: z.number().int().min(4).max(30),
  }),
  /**
   * Created and scheduled from the person's settings (the daily summary), never by the agent or
   * from the Automations page's suggestions.
   */
  managed: z.boolean().optional(),
  /** The playbook the agent follows on each run. */
  instructions: z.string().min(50).max(4000),
});

export type Template = z.infer<typeof TemplateSchema>;

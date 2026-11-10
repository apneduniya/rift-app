import { z } from "zod";
import { CapabilitySchema } from "./capabilities.js";
import { ModeSchema } from "./descriptor.js";
import { ContentBoundsSchema, GrantSchema, GrantTargetSchema } from "./grants.js";
import { DataClassSchema, TierSchema } from "./tiers.js";

/** One approved step of an automation's capability manifest (§3). One YES = a routine grant. */
export const ManifestEntrySchema = z.strictObject({
  capability: CapabilitySchema,
  account: z.string().min(1).optional(),
  target: GrantTargetSchema,
  contentBounds: ContentBoundsSchema.optional(),
});
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

export const InteractiveRunSchema = z.strictObject({
  kind: z.literal("interactive"),
  chatId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
});

export const AutomationRunSchema = z.strictObject({
  kind: z.literal("automation"),
  mode: ModeSchema,
  routineId: z.string().min(1),
  routineVersion: z.number().int().nonnegative(),
  manifest: z.array(ManifestEntrySchema),
  /** First run of a new or edited routine: anything reaching other people is a preview draft. */
  preview: z.boolean(),
  taskId: z.string().min(1).optional(),
});

export const RunSchema = z.discriminatedUnion("kind", [InteractiveRunSchema, AutomationRunSchema]);
export type Run = z.infer<typeof RunSchema>;

/** A time-boxed widening of what one person may see ("Ravi can see Friday pickups this month"). */
export const PeopleGrantSchema = z.strictObject({
  dataClass: DataClassSchema,
  expiresAt: z.number(),
});

export const ActorSchema = z.strictObject({
  tier: TierSchema,
  /** Verified WhatsApp identity or authenticated portal session. Anything else is `unknown`. */
  verified: z.boolean(),
  /** The toolhost restricts results to items shared with or assigned to this person. */
  scopedToActor: z.boolean().optional(),
  /** Unknown people: relayed intros already sent today. */
  relaysToday: z.number().int().nonnegative().optional(),
  peopleGrants: z.array(PeopleGrantSchema).optional(),
});
export type Actor = z.infer<typeof ActorSchema>;

export const GroupTurnSchema = z.strictObject({
  /** Tiers of everyone present; the turn runs at the lowest (intersection of rights). */
  presentTiers: z.array(TierSchema),
  /** Rift was @mentioned or replied to. Without this a group post is proactive. */
  replyingToMention: z.boolean(),
});

export const TaintSchema = z.strictObject({
  /** Untrusted content (email body, forward, group message, web page) is in the run's context. */
  tainted: z.boolean(),
  /**
   * Untrusted content only fills typed, validated slots of a fixed template sent to fixed
   * recipients (§3 Option B). Computed by the slot validator, never by a model.
   */
  typedSlotsOnly: z.boolean(),
});

export const DecisionContextSchema = z.strictObject({
  now: z.number(),
  actor: ActorSchema,
  run: RunSchema,
  taint: TaintSchema,
  group: GroupTurnSchema.optional(),
  /** Result of the code check in §1: recipient and full body verbatim in this verified turn. */
  dictated: z.boolean().optional(),
  /** Any recipient the user has never emailed / invited before. Missing = treated as new. */
  newRecipient: z.boolean().optional(),
  /** Every WhatsApp recipient has messaged Rift first. Missing = treated as no. */
  recipientsHaveMessagedRift: z.boolean().optional(),
  /**
   * For an action that opens a URL (OT-009): the URL is in the person's own message this turn, or
   * Otie's recent web search in this chat returned it. Set by code, never the model. Missing = opens no URL.
   */
  urlGrounded: z.boolean().optional(),
  /**
   * For an action that types text into an open web page (#41): the text is, word for word, in the
   * person's own message this turn. Set by code, never the model. Missing = types nothing.
   */
  typedGrounded: z.boolean().optional(),
  /**
   * The action saves instructions or a schedule Otie later acts on by itself, in its own voice (a
   * routine, OT-010). Set by code, never the model. Missing = it doesn't.
   */
  standingInstructions: z.boolean().optional(),
  /** Hash of the exact tool and arguments, to match once-only approvals. */
  actionHash: z.string().min(1).optional(),
  grants: z.array(GrantSchema),
});
export type DecisionContext = z.infer<typeof DecisionContextSchema>;

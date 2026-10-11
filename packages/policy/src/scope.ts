import { z } from "zod";

/**
 * Scope keys a descriptor's extractor pulls out of the validated tool arguments (§0 `scope`).
 * Grants, manifests and the new-recipient check key on these, never on tool names.
 */
export const ActionScopeSchema = z.strictObject({
  account: z.string().min(1).optional(),
  recipients: z.array(z.string().min(1)).optional(),
  site: z.string().min(1).optional(),
  calendar: z.string().min(1).optional(),
  group: z.string().min(1).optional(),
  /** Fixed template id rendered by code, when the action uses one. */
  templateId: z.string().min(1).optional(),
  topic: z.string().min(1).optional(),
  attachments: z.number().int().nonnegative().optional(),
});
export type ActionScope = z.infer<typeof ActionScopeSchema>;

export type ScopeExtractor<A> = (args: A) => ActionScope;

export function normaliseRecipient(recipient: string): string {
  return recipient.trim().toLowerCase();
}

/** Lower-cased domain of an email address, or undefined if it is not an address. */
export function emailDomain(recipient: string): string | undefined {
  const r = normaliseRecipient(recipient);
  const at = r.lastIndexOf("@");
  if (at <= 0 || at === r.length - 1) return undefined;
  return r.slice(at + 1);
}

/** Exact origin (scheme + host + port) of a site, or undefined if it does not parse. */
export function normaliseSite(site: string): string | undefined {
  try {
    const url = new URL(site.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.origin.toLowerCase();
  } catch {
    return undefined;
  }
}

export type ExtractResult = { ok: true; scope: ActionScope } | { ok: false };

/** Runs a scope extractor and validates its output; any throw or invalid shape fails closed. */
export function extractScope<A>(extractor: ScopeExtractor<A>, args: A): ExtractResult {
  let raw: unknown;
  try {
    raw = extractor(args);
  } catch {
    return { ok: false };
  }
  const parsed = ActionScopeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const scope = parsed.data;
  if (scope.recipients !== undefined) {
    scope.recipients = [...new Set(scope.recipients.map(normaliseRecipient))];
  }
  if (scope.site !== undefined) {
    const site = normaliseSite(scope.site);
    if (site === undefined) return { ok: false };
    scope.site = site;
  }
  return { ok: true, scope };
}

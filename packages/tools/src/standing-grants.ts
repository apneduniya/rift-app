import { uuidv7 } from "@rift/core";
import { schema, type Tx, useGrant, withUser } from "@rift/db";
import {
  type Capability,
  defaultGrantExpiry,
  type Grant,
  type GrantKind,
  GrantSchema,
  normaliseSite,
  type PolicyDescriptor,
} from "@rift/policy";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { ToolContext } from "./context.js";

/**
 * Standing grants from `app.grants` (ADR-0010 §2), loaded only for tools that declare the kinds
 * they honour (`RiftTool.standingGrants`), so no other tool's behaviour changes. As built
 * 2026-10-18 for `vault.use` "Always for this site" (ADR-0017): one grant per login (`account` =
 * the opaque vault item id) and exact origin (`site`), 90 days, created only by the user's own
 * "always" answer to a card that offered it, checked by code.
 */
export async function loadStandingGrants(
  ctx: ToolContext,
  capability: Capability,
  kinds: readonly GrantKind[],
): Promise<Grant[]> {
  if (kinds.length === 0) return [];
  const g = schema.grants;
  const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
    tx
      .select()
      .from(g)
      .where(
        and(
          eq(g.userId, ctx.claims.userId),
          eq(g.capability, capability),
          inArray(g.kind, [...kinds]),
          isNull(g.revokedAt),
        ),
      ),
  );
  return rows.flatMap((r) => {
    const parsed = GrantSchema.safeParse({
      id: r.id,
      capability: r.capability,
      kind: r.kind,
      ...(r.account ? { account: r.account } : {}),
      target: r.scope,
      createdAt: r.createdAt.getTime(),
      expiresAt: r.expiresAt ? r.expiresAt.getTime() : null,
      ...(r.lastUsedAt ? { lastUsedAt: r.lastUsedAt.getTime() } : {}),
      ...(r.maxUses ? { maxUses: r.maxUses } : {}),
      uses: r.uses,
      createdVia: r.createdVia,
      ...(r.sourceApprovalId ? { sourceApprovalId: r.sourceApprovalId } : {}),
      revoked: false,
    });
    return parsed.success ? [parsed.data] : [];
  });
}

/** Counts a use of the grant that let an action run (ADR-0010 §2). */
export async function useStandingGrant(ctx: ToolContext, grantId: string): Promise<void> {
  await withUser(ctx.db, ctx.claims.userId, (tx) => useGrant(tx, grantId));
}

/**
 * The standing grant a user's "always" creates, inside the transaction that settles the card.
 * Only `site` grants for now: the action's exact origin and account, from its prepared arguments.
 */
export async function insertSiteGrant<P>(
  tx: Tx,
  input: {
    userId: string;
    descriptor: PolicyDescriptor<P>;
    args: P;
    approvalId: string;
    now: Date;
  },
): Promise<boolean> {
  const scope = input.descriptor.scope(input.args);
  const site = scope.site === undefined ? undefined : normaliseSite(scope.site);
  if (!site) return false;
  const expires = defaultGrantExpiry("site", { now: input.now.getTime() });
  await tx.insert(schema.grants).values({
    id: uuidv7(),
    userId: input.userId,
    capability: input.descriptor.capability,
    kind: "site",
    scope: { site },
    account: scope.account ?? null,
    expiresAt: expires === null ? null : new Date(expires),
    createdVia: "card",
    sourceApprovalId: input.approvalId,
  });
  return true;
}

import { type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { currentUserId } from "./common.js";

/**
 * Memory scope for the transaction (ADR-0008 "Scope"): `private` for a 1:1 turn, `group` for a
 * group turn. Set by the DAL from the turn token, never from model output.
 */
const scope = sql`app_private.current_scope()`;
const groupId = sql`app_private.current_group_id()`;

/**
 * Rows visible in the current scope: in a private turn the user's own private rows and their
 * households' rows; in a group turn only that group's rows, and only if the user is a current
 * member. Optional `observedAt` hides group rows observed before the newest member joined.
 */
export function visibleInScope(t: {
  visibility: AnyPgColumn;
  ownerUserId: AnyPgColumn;
  householdId: AnyPgColumn;
  groupId: AnyPgColumn;
  observedAt?: AnyPgColumn;
}): SQL {
  const groupTime = t.observedAt
    ? sql` and ${t.observedAt} >= app_private.group_visible_from(${t.groupId})`
    : sql``;
  return sql`(
    (${scope} = 'private' and (
      (${t.visibility} = 'private' and ${t.ownerUserId} = ${currentUserId})
      or (${t.visibility} = 'household' and ${t.householdId} in (select app_private.my_household_ids()))
    ))
    or (${scope} = 'group' and ${t.visibility} = 'group' and ${t.groupId} = ${groupId}
      and ${t.groupId} in (select app_private.my_group_ids())${groupTime})
  )`;
}

/**
 * What a turn may write: private turns write their own private or household rows; group turns
 * write only group rows for their group, with no owner (ADR-0008: group facts belong to the group).
 */
export function writableInScope(t: {
  visibility: AnyPgColumn;
  ownerUserId: AnyPgColumn;
  householdId: AnyPgColumn;
  groupId: AnyPgColumn;
}): SQL {
  return sql`(
    (${scope} = 'private' and ${t.ownerUserId} = ${currentUserId} and (
      (${t.visibility} = 'private' and ${t.householdId} is null and ${t.groupId} is null)
      or (${t.visibility} = 'household' and ${t.groupId} is null
        and ${t.householdId} in (select app_private.my_household_ids()))
    ))
    or (${scope} = 'group' and ${t.visibility} = 'group' and ${t.ownerUserId} is null
      and ${t.groupId} = ${groupId} and ${t.groupId} in (select app_private.my_group_ids()))
  )`;
}

import {
  areJidsSameUser,
  type BaileysEventMap,
  type GroupMetadata,
  isLidUser,
  jidNormalizedUser,
} from "baileys";
import { jidToE164 } from "../phone.js";
import type { MembershipEvent } from "../types.js";
import type { LidResolver, SelfIdentity } from "./normalize.js";

/** A group participant or author as Baileys v7 gives it: a LID, a phone JID, or both. */
interface Person {
  id?: string | undefined;
  lid?: string | undefined;
  phoneNumber?: string | undefined;
}

export interface MembershipContext {
  shard: number;
  self: SelfIdentity;
  resolveLid: LidResolver;
  /** Current members of a group; throws when Rift is no longer in it. */
  groupMetadata: (groupId: string) => Promise<GroupMetadata>;
  now: () => Date;
}

/** E.164 for a person, or null if WhatsApp gave only a LID nobody has mapped yet. */
export async function personE164(
  person: Person,
  ctx: Pick<MembershipContext, "self" | "resolveLid">,
): Promise<string | null> {
  for (const jid of [person.phoneNumber, person.id]) {
    const e164 = jid && !isLidUser(jid) ? jidToE164(jid) : null;
    if (e164) return e164;
  }
  const lid = person.lid ?? (person.id && isLidUser(person.id) ? person.id : undefined);
  if (!lid) return null;
  const { self } = ctx;
  if (self.lid && self.pn && areJidsSameUser(lid, self.lid)) return jidToE164(self.pn);
  return ctx.resolveLid(jidNormalizedUser(lid));
}

async function numbers(people: Person[], ctx: MembershipContext): Promise<string[]> {
  const out = await Promise.all(people.map((p) => personE164(p, ctx)));
  return [...new Set(out.filter((n): n is string => n !== null))];
}

async function current(
  groupId: string,
  ctx: MembershipContext,
): Promise<{ name: string | null; members: string[] } | null> {
  try {
    const meta = await ctx.groupMetadata(groupId);
    return { name: meta.subject || null, members: await numbers(meta.participants, ctx) };
  } catch {
    return null;
  }
}

/** A group Rift was in from the start (`groups.upsert` on create) → "created". */
export async function fromGroupCreate(
  meta: BaileysEventMap["groups.upsert"][number] & { authorPn?: string },
  ctx: MembershipContext,
): Promise<MembershipEvent | null> {
  const actor = await personE164(
    { id: meta.author ?? meta.owner, phoneNumber: meta.authorPn ?? meta.ownerPn },
    ctx,
  );
  if (!actor) return null;
  const all = await numbers(meta.participants, ctx);
  return {
    channel: "whatsapp",
    shard: ctx.shard,
    groupId: meta.id,
    groupName: meta.subject || null,
    action: "created",
    actor,
    participants: all,
    members: all,
    at: ctx.now(),
  };
}

/**
 * Someone added or removed (or left) → "added" / "removed" / "left". Promotions, demotions and
 * number changes don't change who is in the group, so they are ignored. When Rift itself is
 * removed the member list can't be fetched any more and is left empty.
 */
export async function fromParticipantsUpdate(
  update: BaileysEventMap["group-participants.update"],
  ctx: MembershipContext,
): Promise<MembershipEvent | null> {
  if (update.action !== "add" && update.action !== "remove") return null;
  const actor = await personE164({ id: update.author, phoneNumber: update.authorPn }, ctx);
  const participants = await numbers(update.participants, ctx);
  if (!actor || participants.length === 0) return null;
  const left = update.action === "remove" && participants.length === 1 && participants[0] === actor;
  const rift = ctx.self.pn ? jidToE164(ctx.self.pn) : null;
  const riftGone = update.action === "remove" && rift !== null && participants.includes(rift);
  const group = riftGone ? null : await current(update.id, ctx);
  return {
    channel: "whatsapp",
    shard: ctx.shard,
    groupId: update.id,
    groupName: group?.name ?? null,
    action: update.action === "add" ? "added" : left ? "left" : "removed",
    actor,
    participants,
    // If the list can't be fetched (or Rift was removed), fall back to what this event tells us.
    members: group?.members ?? (riftGone ? [] : [...new Set([actor, ...participants])]),
    at: ctx.now(),
  };
}

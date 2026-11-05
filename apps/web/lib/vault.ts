import "server-only";
import { childKeys, uuidv7 } from "@rift/core";
import {
  type Database,
  type VaultActivityRow,
  type VaultCheckRow,
  VaultError,
  type VaultItemRow,
  vaultActivityMine,
  vaultCheckView,
  vaultItemsMine,
  vaultRemoveItem,
  vaultSetPaused,
  vaultSetUseBy,
  vaultStateMine,
  withUser,
} from "@rift/db";
import {
  isPlatformId,
  type Platform,
  type PlatformId,
  PLATFORMS,
  portalOrigin,
  RETURN_PATHS,
  signCheckToken,
  signFormToken,
} from "@rift/vault";
import { config } from "./config";
import { type FamilyMember, getFamily } from "./family";

/**
 * The family Vault on the portal (ADR-0017, ADR-0025). Parents only: children see that it
 * exists, never what is in it. The portal never handles a password: the add-login form and the
 * check-code form post straight to the vault service with a short-lived token signed here. Every
 * read and change goes through the database's own checks (`vault_*` functions).
 */
export const vaultEnabled = (): boolean => config().vault !== null;

export interface VaultChild {
  member: FamilyMember;
  logins: VaultItemRow[];
}

export type VaultPage =
  /** Not a parent: a child, or an adult (ADR-0035), sees only who keeps the logins. */
  | { kind: "child" }
  | { kind: "adult" }
  | {
      kind: "parent";
      paused: boolean;
      /** Children first, then the parents' own logins (Parents Gateway). */
      people: VaultChild[];
      /** The family's parents (who may have Otie use a login shared with "both parents"). */
      parents: FamilyMember[];
      /** Newest first, up to 200 (the page shows the latest; the item drawer filters by login). */
      activity: VaultActivityRow[];
    };

const isParent = (m: Pick<FamilyMember, "role">) => m.role === "admin" || m.role === "co_admin";
const isChild = (m: Pick<FamilyMember, "role">) => m.role === "child" || m.role === "child_profile";

export async function loadVault(db: Database, userId: string): Promise<VaultPage> {
  const family = await getFamily(db, userId);
  if (!family || !isParent({ role: family.myRole }))
    return { kind: family?.myRole === "adult" ? "adult" : "child" };
  try {
    return await withUser(db, userId, async (tx) => {
      const [items, state, activity] = [
        await vaultItemsMine(tx),
        await vaultStateMine(tx),
        await vaultActivityMine(tx, 200),
      ];
      const people = [
        ...family.members.filter(isChild),
        ...family.members.filter((m) => isParent(m)),
      ].map((member) => ({ member, logins: items.filter((i) => i.memberId === member.id) }));
      return {
        kind: "parent" as const,
        paused: state.pausedAt !== null,
        people,
        parents: family.members.filter(isParent),
        activity,
      };
    });
  } catch (error) {
    if (error instanceof VaultError && error.reason === "not_allowed") return { kind: "child" };
    throw error;
  }
}

export async function setPaused(db: Database, userId: string, paused: boolean): Promise<void> {
  await withUser(db, userId, (tx) => vaultSetPaused(tx, paused));
}

export async function setUseBy(
  db: Database,
  userId: string,
  itemId: string,
  useBy: "parents" | "me",
): Promise<boolean> {
  return withUser(db, userId, (tx) => vaultSetUseBy(tx, itemId, useBy));
}

export async function removeLogin(db: Database, userId: string, itemId: string): Promise<boolean> {
  return withUser(db, userId, (tx) => vaultRemoveItem(tx, itemId));
}

/** The platforms a parent may add for this person (MIMS is a child's; Parents Gateway their own). */
export function platformsFor(member: FamilyMember): Platform[] {
  return Object.values(PLATFORMS).filter((p) =>
    p.holder === "child" ? isChild(member) : p.holder === "parent" ? member.isMe : true,
  );
}

export type AddLoginForm =
  | {
      ok: true;
      /** The vault service's endpoint: the form posts there, not to the portal. */
      action: string;
      token: string;
      platform: Platform;
      member: FamilyMember;
      origin: string;
      replacing: boolean;
    }
  | {
      ok: false;
      reason: "off" | "not_parent" | "member" | "platform" | "address";
      member?: FamilyMember;
    };

export type ReturnPath = (typeof RETURN_PATHS)[number];
export const returnPathOf = (v: unknown): ReturnPath =>
  (RETURN_PATHS as readonly unknown[]).includes(v) ? (v as ReturnPath) : "/vault";

/**
 * A signed, single-use form token for adding (or replacing) one login: who it's for, which
 * platform and exact origin, who may use it. The vault service and the database check it again.
 */
export async function addLoginForm(
  db: Database,
  userId: string,
  input: {
    memberId: string;
    platform: string;
    address?: string | undefined;
    label?: string | undefined;
    useBy: "parents" | "me";
    returnTo: ReturnPath;
    replace?: string | undefined;
  },
  now = Date.now(),
): Promise<AddLoginForm> {
  const vault = config().vault;
  if (!vault) return { ok: false, reason: "off" };
  const family = await getFamily(db, userId);
  if (!family || !isParent({ role: family.myRole })) return { ok: false, reason: "not_parent" };
  const member = family.members.find((m) => m.id === input.memberId);
  if (!member) return { ok: false, reason: "member" };
  if (!isPlatformId(input.platform)) return { ok: false, reason: "platform", member };
  const platform = PLATFORMS[input.platform as PlatformId];
  if (!platformsFor(member).some((p) => p.id === platform.id))
    return { ok: false, reason: "platform", member };
  const origin = platform.origin ?? portalOrigin(input.address ?? "");
  if (!origin) return { ok: false, reason: "address", member };
  let itemId = uuidv7();
  if (input.replace) {
    const mine = await withUser(db, userId, (tx) => vaultItemsMine(tx));
    const old = mine.find((i) => i.id === input.replace && i.memberId === member.id);
    if (old) itemId = old.id;
  }
  const label =
    platform.id === "other"
      ? (input.label?.trim() || new URL(origin).hostname).slice(0, 80)
      : platform.name;
  const token = await signFormToken(
    {
      userId,
      householdId: family.householdId,
      memberId: member.id,
      platform: platform.id,
      origin,
      label,
      itemId,
      nonce: uuidv7(),
      useBy: input.useBy,
      returnTo: input.returnTo,
    },
    vault.formKey,
    now,
  );
  return {
    ok: true,
    action: `${vault.publicUrl}/logins`,
    token,
    platform,
    member,
    origin,
    replacing: itemId === input.replace,
  };
}

export type CheckPage =
  | { kind: "missing" }
  | {
      kind: "check";
      check: VaultCheckRow;
      /** For a code check while it waits: the vault service's form and its token. */
      codeForm: { action: string; token: string } | null;
      /**
       * The child's School page key when the login is a child's (matched by name in the viewer's
       * own family, only when exactly one child has it); null otherwise.
       */
      schoolKey: string | null;
    };

/** A login check the signed-in parent must do (Flow E1), or "missing" for anyone else. */
export async function loadCheck(
  db: Database,
  userId: string,
  checkId: string,
  now = Date.now(),
): Promise<CheckPage> {
  const check = await withUser(db, userId, (tx) => vaultCheckView(tx, checkId)).catch(
    (error: unknown) => {
      if (error instanceof VaultError) return null;
      throw error;
    },
  );
  if (!check) return { kind: "missing" };
  const vault = config().vault;
  const codeForm =
    vault && check.kind === "code" && check.state === "waiting"
      ? {
          action: `${vault.publicUrl}/checks/code`,
          token: await signCheckToken(
            { userId, checkId: check.id, taskId: check.taskId },
            vault.formKey,
            now,
          ),
        }
      : null;
  const family = await getFamily(db, userId);
  const children = (family?.members ?? []).filter(isChild);
  const named = children.filter((m) => m.name === check.memberName);
  const schoolKey =
    named.length === 1 && named[0]
      ? (childKeys(children.map((m) => ({ id: m.id, name: m.name }))).get(named[0].id) ?? null)
      : null;
  return { kind: "check", check, codeForm, schoolKey };
}

/**
 * The sign-in check after saving (ADR-0025), in plain words with a tone, or null when none ran.
 * `needs_check` is shown by the login check itself.
 */
export function verifyText(
  state: string | null,
): { text: string; tone: "ok" | "muted" | "warn" } | null {
  switch (state) {
    case null:
    case "needs_check":
      return null;
    case "checking":
      return { text: "Checking it signs in…", tone: "muted" };
    case "ok":
      return { text: "Signs in", tone: "ok" };
    case "login_failed":
      return { text: "The password didn't sign in", tone: "warn" };
    case "not_started":
      return { text: "Not checked yet: Otie can't read portals here", tone: "muted" };
    case "check_timeout":
      return { text: "The login check wasn't done in time", tone: "warn" };
    default:
      return { text: "Couldn't check it just now", tone: "warn" };
  }
}

/** Plain words for the activity log's codes (never values). */
export function activityText(a: VaultActivityRow): string {
  const what = [a.memberName ? `${a.memberName}'s` : null, a.itemLabel ?? "a login"]
    .filter(Boolean)
    .join(" ");
  const who = a.actorIsMe ? "You" : (a.actorName ?? "A parent");
  switch (a.action) {
    case "added":
      return `${who} added ${what}`;
    case "replaced":
      return `${who} replaced the password for ${what}`;
    case "removed":
      // No actor: it went with its child profile, or with the parent who alone could use it.
      return a.actorIsMe || a.actorName ? `${who} removed ${what}` : `${what} was removed`;
    case "paused":
      return `${who} paused the Vault`;
    case "resumed":
      return `${who} resumed the Vault`;
    case "use_by_changed":
      return `${who} changed who can use ${what}`;
    case "used": {
      const result =
        a.result === "ok"
          ? "read"
          : a.result === "needs_check"
            ? "waiting for a login check"
            : a.result === "started"
              ? "reading"
              : a.result === "refused"
                ? "refused"
                : "didn't work";
      return `Otie used ${what} for ${a.actorIsMe ? "you" : (a.actorName ?? "a parent")}: ${result}`;
    }
  }
}

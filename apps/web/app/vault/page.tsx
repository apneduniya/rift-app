import type { VaultActivityRow, VaultItemRow } from "@rift/db";
import { Landmark, Lock, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import { userTimeZone } from "@/lib/activity";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import type { FamilyMember } from "@/lib/family";
import { loadShell } from "@/lib/shell";
import { activityText, loadVault, vaultEnabled, verifyText } from "@/lib/vault";
import { formatWhen } from "@/lib/when";
import { AppShell } from "../_components/app-shell";
import { ConfirmDialog } from "../_components/confirm-dialog";
import { Drawer } from "../_components/drawer";
import { say } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import {
  Banner,
  ButtonLink,
  buttonClass,
  Card,
  EmptyState,
  MemberAvatar,
  Skeleton,
  StatusChip,
} from "../_components/ui";
import { changeUseBy, pauseAll, removeVaultLogin } from "./actions";

export const metadata: Metadata = { title: "Vault" };

/**
 * The family Vault (ADR-0017, ADR-0025) in the approved Otie UI (WP7): "Pause all", the school
 * logins (who each is for, what Otie may do: read only, "needs a login check", who may use it),
 * and the activity log. A login opens in a drawer (`?item=<id>`, integration doc §2.1) with its
 * details, who may use it, its own history, Change password and Remove (with a confirm).
 * Parents only. Passwords are typed only into the add form, which posts to the vault service;
 * this page never shows one, and the AI never sees one.
 */
export default function VaultPage({ searchParams }: PageProps<"/vault">) {
  return (
    <Suspense fallback={<VaultLoading />}>
      <Vault searchParams={searchParams} />
    </Suspense>
  );
}

function VaultLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-14 w-1/3" />
      <Skeleton className="mt-12 h-20 w-full rounded-card" />
      <div className="mt-6 grid gap-6 md:grid-cols-[3fr_2fr]">
        <Skeleton className="h-64 w-full rounded-card" />
        <Skeleton className="h-64 w-full rounded-card" />
      </div>
    </div>
  );
}

const ERRORS: Record<string, string> = {
  expired: "That form was open too long. Add the login again.",
  token_used: "That form was already used. Add the login again if it isn't listed.",
  missing: "Type both the username and the password.",
  not_allowed: "Only a parent can add logins.",
  duplicate: "That login is already saved.",
};

const NO_PASSWORD = new Set(["parents_gateway"]);
const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** The result chip on an activity row (prototype `.log`): the words carry the meaning. */
function resultChip(a: VaultActivityRow) {
  switch (a.result) {
    case "ok":
      return <StatusChip tone="ok">OK</StatusChip>;
    case "started":
      return <StatusChip tone="sky">Reading</StatusChip>;
    case "needs_check":
      return <StatusChip tone="warn">Login check</StatusChip>;
    case "refused":
      return <StatusChip tone="warn">Stopped</StatusChip>;
    default:
      return <StatusChip tone="bad">Didn&rsquo;t work</StatusChip>;
  }
}

async function Vault({ searchParams }: { searchParams: PageProps<"/vault">["searchParams"] }) {
  const p = await requireMember();
  const q = await searchParams;
  const now = new Date();
  const [page, timeZone, shell] = await Promise.all([
    loadVault(db(), p.userId),
    userTimeZone(db(), p.userId),
    loadShell(db(), p, now),
  ]);
  const style = shell.style;
  const when = (d: Date) => formatWhen(d, timeZone, now);

  if (page.kind === "adult")
    return (
      <AppShell shell={shell} current="vault">
        <PageHead
          title="Vault"
          sub="Where the family's parents keep school logins so Otie can read school portals."
          pose="eyes"
        />
        <div className="otie-page">
          <Card>
            <EmptyState title="Only the parents can see what's in it.">
              The owner and co-admins keep school logins here. Only they can see or change them.
            </EmptyState>
          </Card>
        </div>
      </AppShell>
    );

  if (page.kind === "child")
    return (
      <AppShell shell={shell} current="vault">
        <PageHead
          title="Vault"
          sub="Where your parents keep school logins so Otie can read your school portals."
          pose="eyes"
        />
        <div className="otie-page">
          <Card>
            <EmptyState title="Only parents can see what's in it.">
              Your parents keep school logins here so Otie can read your school portals. Only they
              can see or change them.
            </EmptyState>
          </Card>
        </div>
      </AppShell>
    );

  const enabled = vaultEnabled();
  const error = typeof q["error"] === "string" ? (ERRORS[q["error"]] ?? "That didn't work.") : null;
  const logins = page.people.flatMap((x) => x.logins.map((l) => ({ login: l, member: x.member })));
  const itemId = typeof q["item"] === "string" ? q["item"] : null;
  const open = itemId ? (logins.find((x) => x.login.id === itemId) ?? null) : null;
  const me = page.parents.find((m) => m.isMe);

  return (
    <AppShell shell={shell} current="vault">
      {/* Ported wording (integration doc §6.1, #21): school logins only, no cards. */}
      <PageHead
        title="Vault"
        sub="School logins Otie uses to read your children's portals. The AI never sees a password."
        pose="eyes"
        line={
          page.paused
            ? say(style, {
                direct: "Paused. Nothing gets used.",
                warm: "The Vault is paused, so I won't use anything in it.",
                playful: "Paused. Hands off.",
              })
            : say(style, {
                direct: "I use these. I don't look.",
                warm: "I keep these safe, and I never look at them.",
                playful: "Eyes closed. Promise.",
              })
        }
        actions={
          enabled ? (
            <ButtonLink
              href="/vault/add"
              variant="smallDark"
              className="min-h-11 px-[18px] text-[15px]"
            >
              <Plus aria-hidden className="size-4" strokeWidth={2} />
              Add a login
            </ButtonLink>
          ) : undefined
        }
      />
      <div className="otie-page flex flex-col gap-6">
        {typeof q["saved"] === "string" && (
          <Banner tone="sky" title="Saved">
            Otie asks you before it uses a login for the first time.
          </Banner>
        )}
        {error && (
          <Banner tone="bad" title="That login wasn't saved.">
            {error}
          </Banner>
        )}
        {!enabled && <Banner tone="sky" title="Saving logins isn't set up on this server yet." />}

        <Card>
          <form action={pauseAll} className="flex flex-wrap items-center justify-between gap-4">
            <input type="hidden" name="paused" value={page.paused ? "0" : "1"} />
            <span id="pause-label" className="min-w-0 flex-1">
              <b className="block font-semibold">Pause all</b>
              <span className="text-[13px] text-muted">
                Otie stops using every login until you turn this off.
              </span>
            </span>
            <button
              type="submit"
              role="switch"
              aria-checked={page.paused}
              aria-labelledby="pause-label"
              className="otie-hit relative h-7 w-[46px] shrink-0 rounded-full bg-[#cfccc6] transition-colors duration-200 after:absolute after:top-[3px] after:left-[3px] after:size-[22px] after:rounded-full after:bg-white after:shadow-[0_1px_3px_rgb(0_0_0/0.22)] after:transition-transform after:duration-300 after:ease-(--ease-pop) after:content-[''] aria-checked:bg-focus aria-checked:after:translate-x-[18px]"
            />
          </form>
          {page.paused && (
            <div className="mt-3.5">
              <Banner title="The Vault is paused">
                School pages keep their last read until you turn it back on.
              </Banner>
            </div>
          )}
        </Card>

        <div className="otie-cols otie-in">
          <div className="otie-stack">
            {logins.length === 0 ? (
              <Card>
                <EmptyState
                  title="Nothing in the Vault yet."
                  action={
                    enabled ? (
                      <ButtonLink href="/vault/add" variant="smallDark" className="min-h-11 px-5">
                        <Plus aria-hidden className="size-4" strokeWidth={2} />
                        Add a login
                      </ButtonLink>
                    ) : undefined
                  }
                >
                  Add a school login so Otie can read the portal.
                </EmptyState>
              </Card>
            ) : (
              <Card id="logins" title="School logins" flush>
                <ul className={page.paused ? "opacity-60" : ""}>
                  {logins.map(({ login, member }) => (
                    <LoginRow
                      key={login.id}
                      login={login}
                      member={member}
                      users={login.useBy === "me" ? (me ? [me] : []) : page.parents}
                      when={when}
                    />
                  ))}
                </ul>
              </Card>
            )}
          </div>
          <div className="otie-stack">
            <Card
              id="activity"
              title="Activity"
              meta="Every use, with the result"
              className="otie-rows2"
            >
              <ActivityList rows={page.activity.slice(0, 30)} when={when} labelled />
            </Card>
          </div>
        </div>
      </div>

      {itemId ? (
        open ? (
          <LoginDrawer
            login={open.login}
            member={open.member}
            parents={page.parents}
            activity={page.activity.filter((a) => a.itemId === open.login.id)}
            enabled={enabled}
            when={when}
          />
        ) : (
          <Drawer
            title="Not in the Vault"
            closeHref="/vault"
            footer={
              <Link href="/vault" scroll={false} className={buttonClass.quiet}>
                Close
              </Link>
            }
          >
            <p className="text-ink-2">This login was removed, or it isn&rsquo;t one you can see.</p>
          </Drawer>
        )
      ) : null}
    </AppShell>
  );
}

function LoginRow({
  login: l,
  member,
  users,
  when,
}: {
  login: VaultItemRow;
  member: FamilyMember;
  users: FamilyMember[];
  when: (d: Date) => string;
}) {
  const v = verifyText(l.verifyState);
  const forWhom = member.isMe ? "yours" : `for ${first(member.name)}`;
  return (
    <li className="relative grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-line px-4 py-3.5 transition-colors first:border-t-0 hover:bg-[#fbfaf8] tab:px-5.5 desk:grid-cols-[44px_minmax(0,1.3fr)_minmax(0,1fr)_auto]">
      <span
        aria-hidden
        className="grid size-11 place-items-center rounded-[12px] bg-[#efede8] text-ink-2"
      >
        <Landmark className="size-5" strokeWidth={1.8} />
      </span>
      <span className="min-w-0">
        <Link
          href={`/vault?item=${l.id}`}
          scroll={false}
          className="font-semibold after:absolute after:inset-0 after:content-['']"
        >
          {l.label}
        </Link>{" "}
        <span className="text-muted">· {forWhom}</span>
        <span className="block text-[13px] text-muted">
          {[l.usernameHint, `last used ${l.lastUsedAt ? when(l.lastUsedAt) : "not yet"}`]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {v ? (
          <span
            data-testid="verify-state"
            className={`block text-[13px] ${v.tone === "warn" ? "text-warn" : v.tone === "ok" ? "text-ok" : "text-muted"}`}
          >
            {v.text}
          </span>
        ) : null}
      </span>
      <span className="col-start-2 flex flex-wrap items-center gap-1.5 desk:col-start-auto">
        <StatusChip tone="line">Read</StatusChip>
        {l.needsCheck ? <StatusChip tone="warn">Needs a login check</StatusChip> : null}
        {l.needsCheck && l.openCheckId ? (
          // Above the row's link: one tap to the check for the parent who has it.
          <Link
            href={`/vault/check/${l.openCheckId}`}
            className={`${buttonClass.link} relative z-10 min-h-[26px] text-[13px]`}
          >
            Do the login check
          </Link>
        ) : null}
        {l.needsCheck && l.checkBy ? (
          <span className="text-[13px] text-muted">Login check sent to {l.checkBy}</span>
        ) : null}
      </span>
      <span
        className="col-start-3 row-start-1 flex items-center desk:col-start-auto desk:row-start-auto"
        title="Who may use it"
      >
        {users.map((u, i) => (
          <span key={u.id} className={i > 0 ? "-ml-[7px]" : ""}>
            <MemberAvatar name={u.name} colour={u.colour} size="sm" />
          </span>
        ))}
        <span className="sr-only">May use it: {users.map((u) => first(u.name)).join(", ")}</span>
      </span>
    </li>
  );
}

function ActivityList({
  rows,
  when,
  labelled = false,
}: {
  rows: VaultActivityRow[];
  when: (d: Date) => string;
  labelled?: boolean;
}) {
  if (rows.length === 0) return <p className="text-[14px] text-ink-2">Nothing yet.</p>;
  return (
    <ul>
      {rows.map((a) => (
        <li
          key={a.id}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-line py-3 text-[14px] first:border-t-0 first:pt-0 tab:grid-cols-[110px_minmax(0,1fr)_auto]"
        >
          <span className="col-span-2 text-[13px] text-muted tab:col-span-1">{when(a.at)}</span>
          <span className="min-w-0">
            {labelled && a.itemLabel ? <b className="font-semibold">{a.itemLabel} · </b> : null}
            {activityText(a)}
          </span>
          {a.action === "used" ? resultChip(a) : <span />}
        </li>
      ))}
    </ul>
  );
}

function LoginDrawer({
  login: l,
  member,
  parents,
  activity,
  enabled,
  when,
}: {
  login: VaultItemRow;
  member: FamilyMember;
  parents: FamilyMember[];
  activity: VaultActivityRow[];
  enabled: boolean;
  when: (d: Date) => string;
}) {
  const name = first(member.name);
  const added = activity.findLast((a) => a.action === "added");
  const savedBy = added
    ? added.actorIsMe
      ? "You"
      : added.actorName && first(added.actorName)
    : null;
  const v = verifyText(l.verifyState);
  const child = member.role === "child" || member.role === "child_profile";
  const rows: Array<[string, ReactNode]> = [
    ["Login", l.usernameHint ?? (NO_PASSWORD.has(l.platform) ? "Singpass" : "Saved")],
    [
      NO_PASSWORD.has(l.platform) ? "Sign-in" : "Password",
      <span key="pw" className="inline-flex items-start gap-1.5">
        <Lock aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} />
        {NO_PASSWORD.has(l.platform)
          ? "Nothing saved. You approve each sign-in in Singpass on your phone."
          : "Saved. Never shown, not even to the AI."}
      </span>,
    ],
    ["Site", new URL(l.origin).hostname],
    ["For", member.isMe ? "You" : name],
    ...(savedBy ? ([["Saved by", savedBy]] as Array<[string, string]>) : []),
    ["Last used", `${l.lastUsedAt ? when(l.lastUsedAt) : "Not yet"}${v ? ` · ${v.text}` : ""}`],
    ["Last read", l.lastReadOkAt ? when(l.lastReadOkAt) : "Not read yet"],
  ];
  return (
    <Drawer
      eyebrow="School login"
      title={`${l.label} · ${member.isMe ? "Yours" : name}`}
      closeHref="/vault"
      footer={
        <>
          {enabled && !NO_PASSWORD.has(l.platform) ? (
            <ButtonLink
              href={`/vault/add?member=${member.id}&platform=${l.platform}&replace=${l.id}`}
              variant="smallDark"
              className="min-h-11 px-[18px] text-[15px]"
            >
              Change password
            </ButtonLink>
          ) : null}
          <ConfirmDialog
            trigger="Remove"
            triggerClassName={`${buttonClass.small} min-h-11 px-[18px] text-[15px] text-danger! hover:bg-bad-bg`}
            title={`Remove ${l.label}?`}
            confirmLabel="Remove"
            danger
            action={removeVaultLogin}
            fields={{ id: l.id }}
          >
            {/* Ported wording (§6.1): removing deletes what was read with it, so the School page
                doesn't keep it (the prototype says it does). */}
            <p>
              Otie can no longer use it.
              {child ? ` What Otie read with it leaves ${name}'s School page.` : ""} Its activity
              stays in the log.
            </p>
          </ConfirmDialog>
        </>
      }
    >
      <section className="mb-6">
        <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[14px]">
          {rows.map(([k, val]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd className="min-w-0 font-semibold wrap-anywhere">{val}</dd>
            </div>
          ))}
        </dl>
        {l.needsCheck ? (
          <div className="mt-4">
            <Banner
              title={`${l.label} wants a login check`}
              action={
                l.openCheckId ? (
                  <ButtonLink href={`/vault/check/${l.openCheckId}`} variant="smallDark">
                    Do the check
                  </ButtonLink>
                ) : undefined
              }
            >
              {l.checkBy
                ? l.openCheckId
                  ? `Otie sent the link to ${l.checkBy}. You saved this login, so you can do it here too.`
                  : `Login check sent to ${l.checkBy}.`
                : l.openCheckId
                  ? "Otie sent you the link in your chat."
                  : "Ask Otie in chat to read it again for a new link."}
            </Banner>
          </div>
        ) : null}
      </section>

      <section className="mb-6" aria-labelledby="who-may">
        <h3 id="who-may" className="mb-2.5 text-[13px] font-semibold text-muted">
          Who may use it
        </h3>
        {/* Ported wording (§6.1, #22): two choices, not any set of parents. */}
        {l.addedByMe && parents.length > 1 ? (
          <form action={changeUseBy} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="id" value={l.id} />
            {(
              [
                ["parents", "Every parent"],
                ["me", "Only me"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="submit"
                name="useBy"
                value={value}
                aria-pressed={l.useBy === value}
                className="inline-flex min-h-11 items-center gap-2 rounded-control border border-line bg-white px-3.5 text-[14px] font-semibold transition-colors before:size-[18px] before:rounded-full before:border-[1.5px] before:border-[#b8b4ac] before:bg-white before:content-[''] hover:border-line-strong aria-pressed:border-sky aria-pressed:bg-sky-sel aria-pressed:before:border-[5px] aria-pressed:before:border-sky-ink"
              >
                {label}
              </button>
            ))}
          </form>
        ) : (
          <p className="text-[14px] font-semibold">
            {l.useBy === "me" ? "Only the parent who added it" : "Every parent"}
          </p>
        )}
        {l.addedByMe ? null : (
          <p className="mt-2 text-[13px] text-muted">
            Only the parent who added it can change this.
          </p>
        )}
      </section>

      <section className="mb-6" aria-labelledby="may-do">
        <h3 id="may-do" className="mb-2.5 text-[13px] font-semibold text-muted">
          What Otie may do
        </h3>
        {/* Ported wording (§6.1, V6): read is the only thing a login is for. */}
        <StatusChip tone="line">Read only</StatusChip>
        <p className="mt-2 text-[13px] text-muted">
          Otie only reads. It never submits or signs anything.
        </p>
      </section>

      <section aria-labelledby="item-activity">
        <h3 id="item-activity" className="mb-2.5 text-[13px] font-semibold text-muted">
          Activity
        </h3>
        {activity.length === 0 ? (
          <p className="text-[14px] text-ink-2">Not used yet.</p>
        ) : (
          <ActivityList rows={activity.slice(0, 30)} when={when} />
        )}
      </section>
    </Drawer>
  );
}

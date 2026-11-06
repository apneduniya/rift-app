import { Lock, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireProgress } from "@/lib/dal";
import { db } from "@/lib/db";
import { type Family, type FamilyMember, getFamily, roleLabel } from "@/lib/family";
import { pathFor } from "@/lib/onboarding";
import { schoolSettings } from "@/lib/school";
import { loadShell } from "@/lib/shell";
import { COLOUR_NAME } from "@/lib/style";
import { AppShell } from "../_components/app-shell";
import { ConfirmDialog } from "../_components/confirm-dialog";
import { Drawer } from "../_components/drawer";
import { say } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import {
  ButtonLink,
  buttonClass,
  Card,
  EmptyState,
  MemberAvatar,
  memberColourClass,
  Notice,
  Skeleton,
  StatusChip,
} from "../_components/ui";
import { changeRoleForm, handOverForm, removeMemberForm, revokeForm } from "./actions";
import {
  removeConsequence,
  removeTitle,
  roleChangeConsequence,
  roleChoices,
  roleRefusal,
  takenBy,
} from "./_components/family-copy";
import {
  InviteDrawerForm,
  ProfileForm,
  ProfileInvite,
  ResendInvite,
} from "./_components/family-forms";
import { SchoolLinks } from "./_components/school-links";

export const metadata: Metadata = { title: "Family and access" };

/**
 * Family and access (MVP scope Part 6 C; integration doc §4.4, WP3) in the approved UI: members as
 * cards in their colours, open invites with Resend and Revoke, and each child's school calendar
 * links. Drawers are search params on this page (§2.1): `?member=<id>`, `?invite=1` and
 * `?add=child`, rendered by the server, so they work as links and Back closes them.
 *
 * Access (ADR-0035): everyone in the family sees the members; the owner and co-admins invite
 * anyone, edit child profiles, remove anyone but the owner, and move people between co-admin,
 * adult and child; only the owner hands the family over (the database decides every one).
 * Not built, so not shown (§5): who can open each page (C10), a parent recolouring another chat
 * member (C5), Undo after removing (C4).
 */
export default function FamilyPage(props: PageProps<"/family">) {
  return (
    <Suspense fallback={<FamilyLoading />}>
      <FamilyAndAccess {...props} />
    </Suspense>
  );
}

function FamilyLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-14 w-2/3" />
      <Skeleton className="mt-12 h-56 w-full rounded-card" />
    </div>
  );
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);
const plural = (n: number, single: string, many: string) => `${n} ${n === 1 ? single : many}`;

async function FamilyAndAccess({ searchParams }: PageProps<"/family">) {
  const p = await requireProgress();
  if (p.status === "onboarding" && p.step !== "family") redirect(pathFor(p));
  const now = new Date();
  const [family, school, shell, sp] = await Promise.all([
    getFamily(db(), p.userId),
    schoolSettings(db(), p.userId, now),
    loadShell(db(), p, now),
    searchParams,
  ]);
  const canManage = family?.myRole === "admin" || family?.myRole === "co_admin";
  const n = family?.members.length ?? 0;
  const style = p.member?.style;

  return (
    <AppShell shell={shell} current="family">
      <PageHead
        eyebrow={family?.name ?? undefined}
        title="Family and access"
        sub="Who is in your family, and everyone’s colour."
        actions={
          canManage ? (
            <>
              <ButtonLink href="/family?invite=1" scroll={false} variant="smallDark">
                <Plus aria-hidden className="size-4" />
                Invite someone
              </ButtonLink>
              <ButtonLink href="/family?add=child" scroll={false} variant="small">
                Add a child profile
              </ButtonLink>
            </>
          ) : undefined
        }
        pose="wave"
        line={
          !family
            ? null
            : n === 1
              ? say(style, {
                  direct: "Just you so far.",
                  warm: "It's just you so far. Invite your family or add the kids below.",
                  playful: "Party of one. For now.",
                })
              : family.members.every((m) => m.colour)
                ? say(style, {
                    direct: `${n} of you. No shared colours.`,
                    warm: "Everyone has their own colour, so you always know who has what.",
                    playful: `${n} of you, ${n} colours. Tidy.`,
                  })
                : say(style, {
                    direct: `${n} of you.`,
                    warm: `${n} of you. Pick a colour for everyone, so you always know who has what.`,
                    playful: `${n} of you. Some still need a colour.`,
                  })
        }
      />
      <div className="otie-page">
        {!family ? (
          <Card>
            <EmptyState title="You’re not in a family yet." />
          </Card>
        ) : (
          <div className="otie-stack otie-in">
            <Card id="members" title="Members" meta={plural(n, "person", "people")}>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3.5">
                {family.members.map((m) => (
                  <li key={m.id} className="min-w-0">
                    <MemberCard m={m} />
                  </li>
                ))}
              </ul>
            </Card>

            <div className="otie-cols">
              <div className="otie-stack">
                {school && school.length > 0 && p.status !== "onboarding" ? (
                  <SchoolLinks kids={school} />
                ) : null}
                <Card glass>
                  <p className="flex gap-2.5 text-ink-2">
                    <Lock aria-hidden className="mt-1 size-4 shrink-0" />
                    <span>
                      Your own chat with Otie is private: nobody else in the family can open it.
                      Your accounts stay yours.
                    </span>
                  </p>
                </Card>
              </div>
              <div className="otie-stack">{canManage ? <Invites family={family} /> : null}</div>
            </div>
          </div>
        )}
      </div>
      {family ? <FamilyDrawer family={family} sp={sp} canManage={canManage} /> : null}
    </AppShell>
  );
}

function MemberCard({ m }: { m: FamilyMember }) {
  const colour = m.colour ? memberColourClass[m.colour] : undefined;
  return (
    <Link
      href={`/family?member=${m.id}`}
      scroll={false}
      className="flex h-full min-w-0 flex-col gap-2.5 rounded-2xl border border-line bg-white p-[18px] shadow-[0_1px_2px_rgb(28_25_23/0.05)] transition-[transform,box-shadow] duration-200 ease-(--ease-quint) hover:-translate-y-0.5 hover:shadow-card"
    >
      <MemberAvatar name={m.name} colour={m.colour} size="lg" />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2 text-[17px] font-semibold">
          <span className="truncate">{m.name}</span>
          {m.isMe ? <StatusChip tone="sky">You</StatusChip> : null}
        </span>
        <span className="block text-[13px] text-ink-2">
          {[roleLabel(m.role), m.age !== null ? String(m.age) : null, m.schoolLevel]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <span className="mt-auto flex flex-wrap gap-2 pt-1">
        {m.colour ? (
          <StatusChip tone="line">
            <span aria-hidden className={`size-2 rounded-full ${colour?.bg ?? ""}`} />
            {COLOUR_NAME[m.colour]}
          </StatusChip>
        ) : (
          <StatusChip tone="line">No colour yet</StatusChip>
        )}
        {m.status === "profile" ? (
          <StatusChip tone="muted">Profile you manage</StatusChip>
        ) : m.status === "setting_up" ? (
          <StatusChip tone="muted">Setting up</StatusChip>
        ) : (
          <StatusChip tone="sky">Chats with Otie</StatusChip>
        )}
      </span>
    </Link>
  );
}

/** "12 Nov", in the viewer's time zone. */
const shortDate = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(d);

function Invites({ family }: { family: Family }) {
  return (
    <Card id="invites" title="Invites" meta="Single use · 7 days">
      {family.invites.length === 0 ? (
        <p className="text-ink-2">No open invites.</p>
      ) : (
        <ul className="divide-y divide-line/70">
          {family.invites.map((i) => (
            <li
              key={i.id}
              className="flex flex-wrap items-center gap-x-3.5 gap-y-2 py-3.5 first:pt-1 last:pb-0"
            >
              <span className="min-w-0 flex-1 basis-44">
                <span className="block">
                  <b>{i.name}</b> <span className="text-ink-2">· {roleLabel(i.role)}</span>
                </span>
                <span className="block text-[13px] text-muted">
                  {i.status === "expired"
                    ? `Expired ${shortDate(i.expiresAt, family.timeZone)}`
                    : `Link works until ${shortDate(i.expiresAt, family.timeZone)}`}
                </span>
              </span>
              <span className="flex flex-wrap items-center justify-end gap-1.5">
                {i.status === "expired" ? (
                  <StatusChip tone="warn">Expired</StatusChip>
                ) : (
                  <StatusChip tone="sky">Waiting</StatusChip>
                )}
                <ResendInvite id={i.id} name={i.name} expired={i.status === "expired"} />
                {i.status === "pending" ? (
                  <ConfirmDialog
                    trigger="Revoke"
                    triggerClassName={`${buttonClass.quiet} min-h-9 text-[14px] text-danger! hover:text-danger!`}
                    title={`Revoke ${i.name}’s invite?`}
                    confirmLabel="Revoke"
                    danger
                    action={revokeForm}
                    fields={{ id: i.id }}
                  >
                    <p>The link stops working now. You can make a new one later.</p>
                  </ConfirmDialog>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[13px] text-muted">
        A link is shown only when it is made. Resend makes a new one, and the old one stops working.
      </p>
    </Card>
  );
}

function FamilyDrawer({
  family,
  sp,
  canManage,
}: {
  family: Family;
  sp: Record<string, string | string[] | undefined>;
  canManage: boolean;
}) {
  const close = "/family";
  const taken = (except?: string) => takenBy(family.members, except);

  if (canManage && one(sp["invite"]))
    return (
      <Drawer
        eyebrow="Family and access"
        title="Invite someone"
        sub="They get their own chat with Otie. The link works once, for 7 days."
        closeHref={close}
      >
        <InviteDrawerForm />
      </Drawer>
    );

  if (canManage && one(sp["add"]) === "child")
    return (
      <Drawer
        eyebrow="Family and access"
        title="Add a child profile"
        sub="For a child without a phone. Parents manage it: no chat, no sign-in."
        closeHref={close}
      >
        <ProfileForm taken={taken()} closeTo={close} />
      </Drawer>
    );

  const id = one(sp["member"]);
  if (!id) return null;
  const m = family.members.find((x) => x.id === id);
  if (!m)
    return (
      <Drawer title="Not in the family" closeHref={close}>
        <p className="text-ink-2">This person is no longer in the family.</p>
      </Drawer>
    );
  const mayRemove = canManage && !m.isMe && m.role !== "admin";
  const editProfile = canManage && m.role === "child_profile";
  const choices = canManage && !m.isMe && m.userId ? roleChoices(m.role) : [];
  const mayHandOver = family.myRole === "admin" && m.role === "co_admin";
  const refused = roleRefusal(one(sp["error"]));
  const consequence = removeConsequence(m);
  return (
    <Drawer
      eyebrow={roleLabel(m.role)}
      title={m.name}
      closeHref={close}
      footer={
        <>
          {mayRemove ? (
            <ConfirmDialog
              trigger="Remove from the family"
              triggerClassName={`${buttonClass.small} min-h-11 text-danger!`}
              title={removeTitle(m)}
              confirmLabel="Remove"
              danger
              action={removeMemberForm}
              fields={{ id: m.id, back: "/family" }}
            >
              {consequence ? <p>{consequence}</p> : null}
            </ConfirmDialog>
          ) : (
            <span className="flex-1 text-[13px] text-muted">
              {m.isMe ? "This is you." : m.role === "admin" ? "The owner can’t be removed." : null}
            </span>
          )}
          <Link href={close} replace scroll={false} className={`${buttonClass.quiet} ml-auto`}>
            Close
          </Link>
        </>
      }
    >
      <section className="mb-6 flex items-center gap-4">
        <MemberAvatar name={m.name} colour={m.colour} size="lg" />
        <div>
          <p>
            <b>{roleLabel(m.role)}</b>
            {m.age !== null ? ` · ${m.age}` : ""}
            {m.schoolLevel ? ` · ${m.schoolLevel}` : ""}
          </p>
          <p className="text-[13px] text-muted">
            {m.status === "profile"
              ? "No phone. Parents manage this profile."
              : m.status === "setting_up"
                ? "Still setting up their chat with Otie."
                : "Chats with Otie."}
          </p>
        </div>
      </section>

      {refused ? (
        <Notice role="alert" className="mb-6">
          {refused}
        </Notice>
      ) : null}
      {choices.length > 0 || mayHandOver ? (
        <section aria-labelledby="dr-role" className="mb-6">
          <h3 id="dr-role" className="mb-2.5 text-[13px] font-semibold text-muted">
            Role
          </h3>
          <div className="flex flex-wrap gap-2">
            {choices.map((c) => (
              <ConfirmDialog
                key={c.role}
                trigger={c.label}
                triggerClassName={`${buttonClass.small} min-h-11`}
                title={`${c.label.replace("Make", `Make ${m.name}`)}?`}
                confirmLabel={c.label}
                action={changeRoleForm}
                fields={{ id: m.id, role: c.role }}
              >
                <p>{c.says}</p>
                <p className="mt-2">{roleChangeConsequence(m.role, c.role)}</p>
              </ConfirmDialog>
            ))}
            {mayHandOver ? (
              <ConfirmDialog
                trigger="Make owner"
                triggerClassName={`${buttonClass.small} min-h-11`}
                title={`Make ${m.name} the owner?`}
                confirmLabel="Make owner"
                action={handOverForm}
                fields={{ id: m.id }}
              >
                <p>
                  {m.name} runs the family from now on and can&rsquo;t be removed. You stay on as a
                  co-admin. Otie tells {m.name} in their chat.
                </p>
              </ConfirmDialog>
            ) : null}
          </div>
        </section>
      ) : null}
      {editProfile ? (
        <section aria-labelledby="dr-profile" className="mb-6">
          <h3 id="dr-profile" className="mb-2.5 text-[13px] font-semibold text-muted">
            Profile
          </h3>
          <ProfileForm
            member={{
              id: m.id,
              name: m.name,
              age: m.age,
              schoolLevel: m.schoolLevel,
              colour: m.colour,
            }}
            taken={taken(m.id)}
            closeTo={close}
          />
          <div className="mt-6">
            <ProfileInvite id={m.id} name={m.name} />
          </div>
        </section>
      ) : (
        <section aria-labelledby="dr-colour" className="mb-6">
          <h3 id="dr-colour" className="mb-2.5 text-[13px] font-semibold text-muted">
            Colour
          </h3>
          <p className="flex items-center gap-2.5">
            <span
              aria-hidden
              className={`size-6 rounded-full ${m.colour ? (memberColourClass[m.colour]?.bg ?? "") : "bg-member-none"}`}
            />
            {m.colour ? COLOUR_NAME[m.colour] : "No colour yet"}
          </p>
          <p className="mt-2 text-[13px] text-muted">
            {m.isMe ? (
              <>
                Everything you own shows in this colour on Family Week.{" "}
                <Link href="/settings" className={buttonClass.link}>
                  Change it in Settings
                </Link>
              </>
            ) : (
              `Everything ${m.name} owns shows in this colour on Family Week. Each person picks their own colour in Settings.`
            )}
          </p>
        </section>
      )}
      {m.isMe ? (
        <Notice tone="info">
          Leaving the family is in{" "}
          <Link href="/settings" className="font-semibold underline underline-offset-4">
            Settings
          </Link>
          .
        </Notice>
      ) : null}
    </Drawer>
  );
}

"use client";

import { ChevronDown, Link2, MessageCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useState, useTransition } from "react";
import { CopyButton } from "../../_components/copy-button";
import { removalPlanLoss } from "@/lib/leave-copy";
import {
  buttonClass,
  Group,
  inputClass,
  labelClass,
  MemberAvatar,
  Notice,
  StatusChip,
} from "../../_components/ui";
import {
  invite,
  type InviteState,
  type ProfileState,
  remove,
  resend,
  revoke,
  saveChildProfile,
} from "../actions";

/** What the server sends down: plain data only (no tokens; links exist only right after making). */
export interface ManagerMember {
  id: string;
  name: string;
  roleLabel: string;
  role: "admin" | "co_admin" | "child" | "child_profile";
  colour: string | null;
  age: number | null;
  schoolLevel: string | null;
  status: "active" | "setting_up" | "profile";
  isMe: boolean;
  /** Removing them: how many would lose their AI plan, and whether you would. */
  planRelying: number;
  iRelyOnPlan: boolean;
}

export interface ManagerInvite {
  id: string;
  name: string;
  roleLabel: string;
  role: "co_admin" | "child";
  status: "pending" | "expired";
  expires: string;
}

/**
 * Invites and members (Flow A step 7 and the Family and access page; reuses the demo's invites
 * and family screens). Per invite: copy link or send on WhatsApp (only right after it is made or
 * resent — Otie stores only a hash of the token), resend, revoke. A young child is a profile:
 * no invite, the parents manage it.
 */
export function FamilyManager({
  members,
  invites,
  myRole,
  canManage,
  suggestedPartner = null,
}: {
  members: ManagerMember[];
  invites: ManagerInvite[];
  myRole: "admin" | "co_admin" | "child" | "child_profile";
  canManage: boolean;
  /** A partner the person confirmed on "What I learned" (ADR-0023): the co-admin row, filled in. */
  suggestedPartner?: string | null;
}) {
  const router = useRouter();
  const [shown, setShown] = useState<Extract<InviteState, { ok: true }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const hasCoAdmin =
    members.some((m) => m.role === "co_admin") || invites.some((i) => i.role === "co_admin");

  const act = (run: () => Promise<InviteState | boolean>) =>
    start(async () => {
      setError(null);
      const r = await run();
      if (typeof r === "boolean") {
        if (!r) setError("That didn't work. Refresh and try again.");
      } else if (r.ok) setShown(r);
      else if (r.error) setError(r.error);
      router.refresh();
    });

  const mayRemove = (m: ManagerMember) =>
    canManage && !m.isMe && m.role !== "admin" && (m.role !== "co_admin" || myRole === "admin");

  return (
    <div className="mt-8 space-y-8">
      {shown && <LinkPanel state={shown} onClose={() => setShown(null)} />}
      {error && (
        <Notice role="alert" className="mt-2">
          {error}
        </Notice>
      )}

      <section aria-labelledby="members">
        <h2 id="members" className="text-[15px] font-medium">
          Members
        </h2>
        <Group as="ul" className="mt-3">
          {members.map((m) => (
            <li key={m.id} className="p-4">
              <div className="flex items-center gap-3">
                <MemberAvatar name={m.name} colour={m.colour} />
                <div className="min-w-0 flex-1">
                  <p className="text-base leading-snug font-medium">
                    {m.name}
                    {m.isMe && <span className="font-normal text-muted"> (you)</span>}
                  </p>
                  <p className="text-[14px] leading-snug text-muted">
                    {m.roleLabel}
                    {m.age !== null ? ` · ${m.age}` : ""}
                    {m.schoolLevel ? ` · ${m.schoolLevel}` : ""}
                  </p>
                </div>
                {m.status === "setting_up" && <StatusChip tone="muted">Setting up</StatusChip>}
                {mayRemove(m) && (
                  <button
                    className={buttonClass.small}
                    disabled={pending}
                    onClick={() => {
                      if (window.confirm(removeQuestion(m))) act(() => remove(m.id));
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
              {canManage && m.role === "child_profile" && (
                <Disclosure label={`Edit ${m.name}`}>
                  <ProfileForm
                    member={m}
                    onSaved={() => router.refresh()}
                    takenColours={members.filter((x) => x.id !== m.id).map((x) => x.colour)}
                  />
                  <button
                    className={`${buttonClass.quiet} -mx-3 mt-1`}
                    disabled={pending}
                    onClick={() =>
                      act(() => invite({ ok: false, error: null }, inviteForm("child", m)))
                    }
                  >
                    <Link2 aria-hidden className="size-4" />
                    {m.name} has a phone now: make an invite
                  </button>
                </Disclosure>
              )}
            </li>
          ))}
        </Group>
      </section>

      {canManage && invites.length > 0 && (
        <section aria-labelledby="invites">
          <h2 id="invites" className="text-[15px] font-medium">
            Invitations
          </h2>
          <Group as="ul" className="mt-3">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 p-4">
                <MemberAvatar name={i.name} colour={null} />
                <div className="min-w-0 flex-1">
                  <p className="text-base leading-snug font-medium">{i.name}</p>
                  <p className="text-[14px] leading-snug text-muted">
                    {i.roleLabel} ·{" "}
                    {i.status === "expired" ? "expired" : `link works until ${i.expires}`}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    className={buttonClass.small}
                    disabled={pending}
                    onClick={() => act(() => resend(i.id, i.name))}
                  >
                    {i.status === "expired" ? "New link" : "Resend"}
                  </button>
                  <button
                    className={buttonClass.small}
                    disabled={pending}
                    onClick={() => act(() => revoke(i.id))}
                  >
                    Revoke
                  </button>
                </div>
              </li>
            ))}
          </Group>
          <p className="mt-2 text-[13px] text-muted">
            Links work once, for 7 days. A new link stops the old one working.
          </p>
        </section>
      )}

      {canManage && (
        <section aria-labelledby="add" className="space-y-3">
          <h2 id="add" className="text-[15px] font-medium">
            Add someone
          </h2>
          {myRole === "admin" && !hasCoAdmin && (
            <InviteForm
              role="co_admin"
              title={
                suggestedPartner ? `${suggestedPartner} · co-admin` : "Your partner · co-admin"
              }
              hint={
                suggestedPartner
                  ? "From what Otie learned. Their own chat with Otie. They help run the family."
                  : "Their own chat with Otie. They help run the family."
              }
              defaultName={suggestedPartner ?? ""}
              open={Boolean(suggestedPartner)}
              onDone={(r) => setShown(r)}
            />
          )}
          <InviteForm
            role="child"
            title="A child with a phone"
            hint="Their own chat with Otie, and their own School page."
            onDone={(r) => setShown(r)}
          />
          <Disclosure label="A young child without a phone">
            <p className="mb-3 text-[14px] text-muted">
              A profile you manage. No chat, no sign-in. They show on Family Week and get a School
              page you see.
            </p>
            <ProfileForm
              onSaved={() => router.refresh()}
              takenColours={members.map((m) => m.colour)}
            />
          </Disclosure>
        </section>
      )}
    </div>
  );
}

/** What removing someone does, said before it happens (the same path as leaving, ADR-0021). */
function removeQuestion(m: ManagerMember): string {
  if (m.role === "child_profile") return `Remove ${m.name}'s profile from the family?`;
  return `Remove ${m.name} from the family? Their calendars leave the family's week, an AI plan they share stops being shared, and they're signed out.${removalPlanLoss(m)} Otie tells them, and anyone who relied on their plan, in their chats.`;
}

function inviteForm(role: "co_admin" | "child", m?: ManagerMember): FormData {
  const f = new FormData();
  f.set("role", role);
  f.set("name", m?.name ?? "");
  if (m) f.set("memberId", m.id);
  return f;
}

function Disclosure({
  label,
  children,
  open = false,
}: {
  label: string;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details open={open} className="group mt-2 rounded-2xl border border-line bg-white">
      <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-2 px-4 text-[15px] font-medium">
        {label}
        <ChevronDown
          aria-hidden
          className="size-4 text-muted transition-transform duration-200 group-open:rotate-180"
        />
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}

function InviteForm({
  role,
  title,
  hint,
  onDone,
  defaultName = "",
  open = false,
}: {
  role: "co_admin" | "child";
  title: string;
  hint: string;
  onDone: (r: Extract<InviteState, { ok: true }>) => void;
  defaultName?: string;
  open?: boolean;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<InviteState, FormData>(
    async (prev, form) => {
      const r = await invite(prev, form);
      if (r.ok) {
        onDone(r);
        router.refresh();
      }
      return r;
    },
    { ok: false, error: null },
  );
  const id = `invite-${role}`;
  return (
    <Disclosure label={title} open={open}>
      <p className="mb-3 text-[14px] text-muted">{hint}</p>
      <form action={action}>
        <input type="hidden" name="role" value={role} />
        <label htmlFor={id} className={labelClass}>
          First name
        </label>
        <div className="mt-2 flex gap-2">
          <input
            id={id}
            name="name"
            required
            maxLength={40}
            autoComplete="off"
            defaultValue={defaultName}
            className={inputClass}
            placeholder={role === "co_admin" ? "e.g. Arjun" : "e.g. Aarav"}
          />
          <button className={`${buttonClass.small} min-h-12`} disabled={pending}>
            Make link
          </button>
        </div>
        {!state.ok && state.error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {state.error}
          </p>
        )}
      </form>
    </Disclosure>
  );
}

const COLOURS = ["cinnamon", "sage", "coral", "plum", "sky", "teal", "gold", "rose"] as const;

function ProfileForm({
  member,
  onSaved,
  takenColours,
}: {
  member?: ManagerMember;
  onSaved: () => void;
  takenColours: Array<string | null>;
}) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(
    async (prev, form) => {
      const r = await saveChildProfile(prev, form);
      if (r.ok) onSaved();
      return r;
    },
    { ok: false, error: null },
  );
  const p = member?.id ?? "new";
  return (
    <form action={action} className="space-y-3">
      {member && <input type="hidden" name="id" value={member.id} />}
      <div>
        <label htmlFor={`pname-${p}`} className={labelClass}>
          First name
        </label>
        <input
          id={`pname-${p}`}
          name="name"
          required
          maxLength={40}
          defaultValue={member?.name ?? ""}
          className={`${inputClass} mt-2`}
          placeholder="e.g. Ethan"
        />
      </div>
      <div className="flex gap-2">
        <div className="w-24">
          <label htmlFor={`page-${p}`} className={labelClass}>
            Age
          </label>
          <input
            id={`page-${p}`}
            name="age"
            inputMode="numeric"
            pattern="[0-9]{1,2}"
            defaultValue={member?.age ?? ""}
            className={`${inputClass} mt-2`}
          />
        </div>
        <div className="flex-1">
          <label htmlFor={`plevel-${p}`} className={labelClass}>
            School level (optional)
          </label>
          <input
            id={`plevel-${p}`}
            name="schoolLevel"
            maxLength={40}
            defaultValue={member?.schoolLevel ?? ""}
            className={`${inputClass} mt-2`}
            placeholder="e.g. K2, P4"
          />
        </div>
      </div>
      <div>
        <label htmlFor={`pcolour-${p}`} className={labelClass}>
          Colour
        </label>
        <select
          id={`pcolour-${p}`}
          name="colour"
          defaultValue={member?.colour ?? ""}
          className={`${inputClass} mt-2`}
        >
          <option value="">Pick later</option>
          {COLOURS.map((c) => (
            <option key={c} value={c} disabled={takenColours.includes(c)}>
              {c[0]?.toUpperCase()}
              {c.slice(1)}
              {takenColours.includes(c) ? " (taken)" : ""}
            </option>
          ))}
        </select>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
      {state.ok && (
        <p role="status" className="text-sm text-ok">
          Saved.
        </p>
      )}
      <button className={buttonClass.secondary} disabled={pending}>
        {member ? "Save" : "Add profile"}
      </button>
    </form>
  );
}

function LinkPanel({
  state,
  onClose,
}: {
  state: Extract<InviteState, { ok: true }>;
  onClose: () => void;
}) {
  return (
    <div role="status" className="rounded-2xl border border-cinnamon/40 bg-cream/50 p-4">
      <p className="text-base font-medium">{state.name}&rsquo;s invite link</p>
      <p className="mt-1 text-[14px] text-muted">
        Send it now: for your security it is shown only once. It works once, for 7 days.
      </p>
      <p className="mt-3 rounded-xl bg-white px-3 py-2 font-mono text-[13px] break-all">
        {state.link}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(state.message)}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass.small}
        >
          <MessageCircle aria-hidden className="size-4" />
          Send on WhatsApp
        </a>
        <CopyButton text={state.link} label="Copy link" />
        <button className={buttonClass.quiet} onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

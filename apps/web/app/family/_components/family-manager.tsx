"use client";

import { ChevronDown, Link2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useState, useTransition } from "react";
import { ConfirmDialog } from "../../_components/confirm-dialog";
import {
  buttonClass,
  Group,
  inputClass,
  labelClass,
  MemberAvatar,
  Notice,
  StatusChip,
} from "../../_components/ui";
import { invite, type InviteState, removeMemberForm, resend, revoke } from "../actions";
import { removeConsequence, removeTitle, takenBy } from "./family-copy";
import { LinkPanel, ProfileForm } from "./family-forms";

/** What the server sends down: plain data only (no tokens; links exist only right after making). */
export interface ManagerMember {
  id: string;
  name: string;
  roleLabel: string;
  role: "admin" | "co_admin" | "adult" | "child" | "child_profile";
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
  role: "co_admin" | "adult" | "child";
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
  canManage,
  suggestedPartner = null,
}: {
  members: ManagerMember[];
  invites: ManagerInvite[];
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

  const mayRemove = (m: ManagerMember) => canManage && !m.isMe && m.role !== "admin";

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
                  <ConfirmDialog
                    trigger="Remove"
                    title={removeTitle(m)}
                    confirmLabel="Remove"
                    danger
                    action={removeMemberForm}
                    fields={{ id: m.id, back: "/start/family" }}
                  >
                    {removeConsequence(m) ? <p>{removeConsequence(m)}</p> : null}
                  </ConfirmDialog>
                )}
              </div>
              {canManage && m.role === "child_profile" && (
                <Disclosure label={`Edit ${m.name}`}>
                  <ProfileForm member={m} taken={takenBy(members, m.id)} />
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
          {/* The partner Otie learned about fills in the first co-admin row (ADR-0023). */}
          <InviteForm
            role="co_admin"
            title={
              hasCoAdmin
                ? "Another parent · co-admin"
                : suggestedPartner
                  ? `${suggestedPartner} · co-admin`
                  : "Your partner · co-admin"
            }
            hint={
              suggestedPartner && !hasCoAdmin
                ? "From what Otie learned. Their own chat with Otie. They help run the family."
                : "Their own chat with Otie. They help run the family."
            }
            defaultName={hasCoAdmin ? "" : (suggestedPartner ?? "")}
            open={Boolean(suggestedPartner) && !hasCoAdmin}
            onDone={(r) => setShown(r)}
          />
          <InviteForm
            role="adult"
            title="An adult"
            hint="A grown-up, like a grandparent or an older child: their own chat with Otie and Family Week, without the parents' pages."
            onDone={(r) => setShown(r)}
          />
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
            <ProfileForm taken={takenBy(members)} />
          </Disclosure>
        </section>
      )}
    </div>
  );
}

function inviteForm(role: "co_admin" | "adult" | "child", m?: ManagerMember): FormData {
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
  role: "co_admin" | "adult" | "child";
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
            placeholder={role === "child" ? "e.g. Aarav" : "e.g. Arjun"}
          />
          <button className={`${buttonClass.small} min-h-12`} disabled={pending}>
            {!state.ok && state.duplicate ? "Invite anyway" : "Make link"}
          </button>
        </div>
        {!state.ok && state.duplicate ? (
          <input type="hidden" name="confirmDuplicate" value={state.duplicate} />
        ) : null}
        {!state.ok && state.error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {state.error}
          </p>
        )}
      </form>
    </Disclosure>
  );
}

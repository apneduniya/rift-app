"use client";

import { Link2, MessageCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import { PROFILE_AGE } from "@/lib/family-rules";
import { COLOUR_NAME } from "@/lib/style";
import { Segmented, Swatches } from "../../_components/controls";
import { CopyButton } from "../../_components/copy-button";
import { buttonClass, inputClass, labelClass, Notice } from "../../_components/ui";
import { invite, type InviteState, type ProfileState, resend, saveChildProfile } from "../actions";

/**
 * The Family forms, shared by Family and access (in drawers, `?invite=1`, `?add=child`,
 * `?member=`) and the sign-up family step (inline). Invite links are shown once, from the action's
 * answer, and only ever live in this component's state: never in a URL (Otie stores a hash).
 */

const COLOURS = ["cinnamon", "sage", "coral", "plum", "sky", "teal", "gold", "rose"] as const;

export type OkInvite = Extract<InviteState, { ok: true }>;

/** The link, right after it is made: Send on WhatsApp (from the parent's own WhatsApp) or copy. */
export function LinkPanel({ state, onClose }: { state: OkInvite; onClose?: () => void }) {
  return (
    <div role="status" className="space-y-3">
      <p className="text-[15px] font-semibold">{state.name}&rsquo;s invite link</p>
      <p className="flex items-center gap-2 rounded-control bg-[#f7f5f1] px-3.5 py-3 font-mono text-[14px] break-all">
        <Link2 aria-hidden className="size-4 shrink-0 text-muted" />
        {state.link}
      </p>
      <div className="flex flex-wrap items-center gap-2.5">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(state.message)}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass.smallDark}
        >
          <MessageCircle aria-hidden className="size-4" />
          Send on WhatsApp
        </a>
        <CopyButton text={state.link} label="Copy link" />
        {onClose ? (
          <button type="button" className={buttonClass.quiet} onClick={onClose}>
            Done
          </button>
        ) : null}
      </div>
      <p className="text-[13px] text-muted">
        For your security it is shown only once. It works once, for 7 days. When {state.name} opens
        it, they sign in and send Otie one WhatsApp message.
      </p>
    </div>
  );
}

/**
 * The invite drawer's form: their name and their role. A child with a phone gets their own chat;
 * only the admin invites a co-admin, and a family has one.
 */
export function InviteDrawerForm({
  coAdmin,
}: {
  /** Whether the co-admin choice is open, and why not when it isn't. */
  coAdmin: { allowed: boolean; why: string | null };
}) {
  const router = useRouter();
  const [role, setRole] = useState<"child" | "co_admin">("child");
  const [state, action, pending] = useActionState<InviteState, FormData>(
    async (prev, form) => {
      const r = await invite(prev, form);
      if (r.ok) router.refresh();
      return r;
    },
    { ok: false, error: null },
  );
  if (state.ok) return <LinkPanel state={state} />;
  return (
    <form action={action} className="space-y-4" id="invite-form">
      <div>
        <label htmlFor="invite-name" className={labelClass}>
          Their name
        </label>
        <input
          id="invite-name"
          name="name"
          required
          maxLength={40}
          autoComplete="off"
          autoFocus
          className={`${inputClass} mt-1.5`}
          placeholder={role === "co_admin" ? "e.g. Arjun" : "e.g. Aarav"}
        />
      </div>
      <div>
        <span id="invite-role" className={labelClass}>
          Role
        </span>
        <div className="mt-1.5">
          <Segmented
            label="Role"
            name="role"
            value={role}
            onChange={(v) => setRole(v === "co_admin" ? "co_admin" : "child")}
            options={[
              { value: "child", label: "Child with a phone" },
              { value: "co_admin", label: "Co-admin", disabled: !coAdmin.allowed },
            ]}
          />
        </div>
        <p className="mt-1.5 text-[13px] text-muted">
          {role === "co_admin"
            ? "Their own chat with Otie. They help run the family."
            : (coAdmin.why ?? "Their own chat with Otie, and their own School page.")}
        </p>
      </div>
      {!state.ok && state.error ? <Notice role="alert">{state.error}</Notice> : null}
      {!state.ok && state.duplicate ? (
        <input type="hidden" name="confirmDuplicate" value={state.duplicate} />
      ) : null}
      <button type="submit" className={buttonClass.smallDark} disabled={pending}>
        {pending
          ? "Making the link…"
          : !state.ok && state.duplicate
            ? "Invite anyway"
            : "Make the invite link"}
      </button>
    </form>
  );
}

/** "Resend" or "Send a new link" on an invite: a new link, shown once; the old one stops. */
export function ResendInvite({
  id,
  name,
  expired,
}: {
  id: string;
  name: string;
  expired: boolean;
}) {
  const router = useRouter();
  const [shown, setShown] = useState<OkInvite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <button
        type="button"
        className={expired ? buttonClass.smallDark : buttonClass.small}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await resend(id, name);
            if (r.ok) setShown(r);
            else setError(r.error ?? "That didn't work. Refresh and try again.");
            router.refresh();
          })
        }
      >
        {expired ? "Send a new link" : "Resend"}
      </button>
      {shown || error ? (
        <div className="basis-full pt-2">
          {shown ? <LinkPanel state={shown} onClose={() => setShown(null)} /> : null}
          {error ? <Notice role="alert">{error}</Notice> : null}
        </div>
      ) : null}
    </>
  );
}

/** A profile's child got a phone: an invite that turns the profile into their own chat. */
export function ProfileInvite({ id, name }: { id: string; name: string }) {
  const [state, setState] = useState<InviteState>({ ok: false, error: null });
  const [pending, start] = useTransition();
  if (state.ok) return <LinkPanel state={state} />;
  return (
    <div className="space-y-2">
      <button
        type="button"
        className={buttonClass.small}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const f = new FormData();
            f.set("role", "child");
            f.set("name", name);
            f.set("memberId", id);
            setState(await invite({ ok: false, error: null }, f));
          })
        }
      >
        <Link2 aria-hidden className="size-4" />
        {name} has a phone now: make an invite
      </button>
      {state.error ? <Notice role="alert">{state.error}</Notice> : null}
    </div>
  );
}

export interface ProfileMember {
  id: string;
  name: string;
  age: number | null;
  schoolLevel: string | null;
  colour: string | null;
}

/**
 * Add or edit a young child's profile: name, age, school level and colour (taken colours are
 * crossed out). `closeTo`: in a drawer, where to go once saved.
 */
export function ProfileForm({
  member,
  taken,
  closeTo,
  onSaved,
}: {
  member?: ProfileMember;
  /** Colour → whose it is, for everyone else in the family. */
  taken: Record<string, string>;
  closeTo?: string;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<ProfileState, FormData>(
    async (prev, form) => {
      const r = await saveChildProfile(prev, form);
      if (r.ok) {
        onSaved?.();
        if (closeTo) router.replace(closeTo, { scroll: false });
        router.refresh();
      }
      return r;
    },
    { ok: false, error: null },
  );
  const p = member?.id ?? "new";
  return (
    <form action={action} className="space-y-4">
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
          autoComplete="off"
          defaultValue={member?.name ?? ""}
          className={`${inputClass} mt-1.5`}
          placeholder="e.g. Ethan"
        />
      </div>
      <div className="flex gap-3">
        <div className="w-24">
          <label htmlFor={`page-${p}`} className={labelClass}>
            Age
          </label>
          <input
            id={`page-${p}`}
            name="age"
            type="number"
            inputMode="numeric"
            min={PROFILE_AGE.min}
            max={PROFILE_AGE.max}
            aria-describedby={`page-${p}-hint`}
            defaultValue={member?.age ?? ""}
            className={`${inputClass} mt-1.5`}
          />
        </div>
        <div className="min-w-0 flex-1">
          <label htmlFor={`plevel-${p}`} className={labelClass}>
            School level (optional)
          </label>
          <input
            id={`plevel-${p}`}
            name="schoolLevel"
            maxLength={40}
            defaultValue={member?.schoolLevel ?? ""}
            className={`${inputClass} mt-1.5`}
            placeholder="e.g. K2, P4"
          />
        </div>
      </div>
      <p id={`page-${p}-hint`} className="-mt-2 text-[13px] text-muted">
        Use an age from {PROFILE_AGE.min} to {PROFILE_AGE.max}. A child with a phone gets their own
        chat: invite them instead.
      </p>
      <fieldset>
        <legend className={labelClass}>Colour</legend>
        <div className="mt-1">
          <Swatches
            defaultValue={member?.colour ?? null}
            colours={COLOURS.map((c) => ({
              id: c,
              label: COLOUR_NAME[c],
              takenBy: c === member?.colour ? null : (taken[c] ?? null),
            }))}
          />
        </div>
        <p className="mt-1 text-[13px] text-muted">
          Everything {member ? `${member.name} owns` : "they own"} shows in this colour on Family
          Week. A crossed-out colour belongs to someone else.
        </p>
      </fieldset>
      {state.error && <Notice role="alert">{state.error}</Notice>}
      {state.duplicate ? (
        <input type="hidden" name="confirmDuplicate" value={state.duplicate} />
      ) : null}
      {state.ok && !closeTo && (
        <p role="status" className="text-[14px] text-ok">
          Saved.
        </p>
      )}
      <button className={buttonClass.smallDark} disabled={pending}>
        {member ? "Save profile" : state.duplicate ? "Add anyway" : "Add profile"}
      </button>
    </form>
  );
}

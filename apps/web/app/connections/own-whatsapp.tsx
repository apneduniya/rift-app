"use client";

import { Check, MessageCircle, Smartphone, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { OwnWhatsAppChat, OwnWhatsAppPhone, OwnWhatsAppView } from "@/lib/own-whatsapp";
import { ConfirmDialog } from "../_components/confirm-dialog";
import { Segmented } from "../_components/controls";
import { Banner, buttonClass, inputClass, labelClass, StatusChip } from "../_components/ui";

/**
 * Linked WhatsApp on Connections (ADR-0030 as amended 2026-10-22; integration doc N8, N9). A
 * parent links any WhatsApp they have in hand as a read-only linked device (theirs, a child's in
 * the family, or someone else's, with an optional label), as many as they like, picks the groups
 * Otie may read on each (default none), unlinks (what was saved stays) and deletes saved messages,
 * one group or a whole phone, as separate confirmed steps. A child's phone shows for both
 * parents. Someone who is no longer a parent sees their old phones only to delete them. The
 * first state comes from the server; after that it talks to `/api/own-whatsapp` and polls only
 * while a pairing is waiting. Every check is the database's; this only draws its answers.
 *
 * Groups, never "chats": one-to-one chats aren't offered (integration doc §6 #9).
 */

const REASON: Record<string, string> = {
  not_allowed: "Only parents can link a WhatsApp.",
  unknown_chat: "That group isn't in the list any more. Reload the page.",
  unknown_link: "That phone isn't linked here any more. Reload the page.",
  unknown_child: "That child isn't in your family on Otie any more.",
  bad_number: "Type the phone's full number with its country code, like +65 8123 4567.",
  bad_label: "Keep the name to 40 characters.",
  paused: "Linking is paused for now. Try again later.",
};
const failed = (reason: string | undefined) =>
  (reason && REASON[reason]) ?? "That didn't work. Try again.";

type Outcome =
  { ok: true; linkId?: string; picked?: number; deleted?: number } | { ok: false; reason?: string };
type Act = (
  body: object,
  done: (o: Extract<Outcome, { ok: true }>) => string | null,
) => Promise<void>;

async function send(body: object): Promise<Outcome> {
  try {
    const res = await fetch("/api/own-whatsapp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    return ((await res.json()) as Outcome) ?? { ok: false };
  } catch {
    return { ok: false };
  }
}

async function load(): Promise<OwnWhatsAppView | null> {
  try {
    const res = await fetch("/api/own-whatsapp", { cache: "no-store" });
    return res.ok ? ((await res.json()) as OwnWhatsAppView) : null;
  } catch {
    return null;
  }
}

const plural = (n: number, w: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? w : `${w}s`}`;

function when(iso: string, timeZone: string, time = false): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    ...(time ? { hour: "numeric", minute: "2-digit", hour12: true } : {}),
    timeZone,
  }).format(new Date(iso));
}

/** Whose phone it is, and who linked it if it wasn't this person. */
function whoseLine(p: OwnWhatsAppPhone): string {
  const whose =
    p.whose === "mine"
      ? p.mine
        ? "Your phone"
        : `${p.linkedBy}'s phone`
      : p.whose === "child"
        ? p.childName
          ? `${p.childName}'s phone`
          : "A child's phone"
        : "Someone else's phone";
  return [p.label && p.label !== whose ? whose : null, p.mine ? null : `Linked by ${p.linkedBy}`]
    .filter(Boolean)
    .join(" · ");
}

/** Why a link ended, in plain words. */
function ended(p: OwnWhatsAppPhone, timeZone: string): { chip: string; text: string } {
  const at = p.endedAt ? ` on ${when(p.endedAt, timeZone)}` : "";
  const who = p.mine ? "you" : p.linkedBy;
  switch (p.endReason) {
    case "already_linked":
      return {
        chip: "Already linked",
        text: "That WhatsApp is already linked in Otie, so it wasn't linked again.",
      };
    case "otie_number":
      return { chip: "Otie's number", text: "That was Otie's own number. Link another phone." };
    case "other_account":
      return {
        chip: "Not your number",
        text: "That wasn't the number you message Otie from, which Otie needed then.",
      };
    case "forbidden":
      return {
        chip: "WhatsApp refused",
        text: "WhatsApp refused the link. Check the phone, then link again if you want to.",
      };
    case "pair_expired":
      return { chip: "Not linked", text: "Nothing was scanned or typed in time. Try again." };
    case "logged_out":
      return {
        chip: "Unlinked",
        text: `It was logged out from the phone's Linked devices${at}. Otie stopped reading.`,
      };
    case "left_household":
      return {
        chip: "Unlinked",
        text: `It was unlinked when ${who} left the family on Otie${at}. Otie stopped reading.`,
      };
    case "removed":
      return {
        chip: "Unlinked",
        text: `It was unlinked when ${who === "you" ? "you were" : `${who} was`} removed from the family on Otie${at}. Otie stopped reading.`,
      };
    case "child_left":
      return {
        chip: "Unlinked",
        text: `It was unlinked when ${p.childName ?? "the child"} left the family on Otie${at}. Otie stopped reading.`,
      };
    case "role_changed":
      return {
        chip: "Unlinked",
        text: `It was unlinked when a role changed in the family on Otie${at} (only parents read WhatsApp, and only for children). Otie stopped reading.`,
      };
    default:
      return { chip: "Unlinked", text: `It was unlinked${at}. Otie stopped reading.` };
  }
}

/** A saved group's state: reading, disconnected, and a stretch that may be missing. */
function chatState(c: OwnWhatsAppChat, timeZone: string): string[] {
  const out = [
    c.disconnectedAt
      ? `Disconnected ${when(c.disconnectedAt, timeZone)}`
      : c.picked
        ? "Reading"
        : "Not read",
    plural(c.savedMessages, "saved message"),
  ];
  // An open-ended gap on a disconnected group says no more than "Disconnected <date>".
  if (c.gap && (c.gap.to || !c.disconnectedAt))
    out.push(
      c.gap.to
        ? `Messages between ${when(c.gap.from, timeZone, true)} and ${when(c.gap.to, timeZone, true)} may be missing`
        : `Messages since ${when(c.gap.from, timeZone, true)} may be missing`,
    );
  return out;
}

export function OwnWhatsApp({
  initial,
  timeZone,
  base = "/connections",
}: {
  initial: OwnWhatsAppView;
  timeZone: string;
  /** The page it sits on; the group picker is `<base>?groups=<phone id>` (sign-up uses it too). */
  base?: string;
}) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A new key after each confirm closes its dialog (it remounts closed).
  const [round, setRound] = useState(0);
  // The phones this person is pairing: when one links, its group picker opens.
  const waiting = useRef(
    new Set(initial.phones.filter((p) => p.mine && p.status === "pairing").map((p) => p.id)),
  );

  // Poll while a pairing waits for the phone (ADR-0030: every 2–3 s); on linked, pick groups.
  const pairing = view.phones.some((p) => p.mine && p.status === "pairing");
  useEffect(() => {
    if (!pairing) return;
    let gone = false;
    const timer = setTimeout(async () => {
      const next = await load();
      if (gone || !next) return;
      setView(next);
      const linked = next.phones.find((p) => waiting.current.has(p.id) && p.status === "linked");
      for (const p of next.phones) if (p.status !== "pairing") waiting.current.delete(p.id);
      if (linked) {
        router.push(`${base}?groups=${linked.id}`, { scroll: false });
        router.refresh();
      }
    }, 2500);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [view, pairing, router, base]);

  const act: Act = async (body, done) => {
    setBusy(true);
    setMessage(null);
    const r = await send(body);
    if (r.ok && r.linkId) waiting.current.add(r.linkId);
    const next = await load();
    if (next) setView(next);
    setBusy(false);
    setRound((n) => n + 1);
    setMessage(r.ok ? done(r) : failed(r.reason));
    router.refresh();
  };

  const linked = view.phones.filter((p) => p.status === "linked").length;

  return (
    <div className="grid gap-4" aria-busy={busy}>
      <div className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1">
        <span
          aria-hidden
          className="row-span-2 grid size-11 place-items-center rounded-[12px] bg-[#efede8] text-ink-2"
        >
          <MessageCircle className="size-5" strokeWidth={1.8} />
        </span>
        <h3 className="min-w-0 font-semibold">Linked WhatsApp</h3>
        <span className="otie-row-end justify-self-end">
          {linked > 0 ? (
            <StatusChip tone="ok">
              <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
              {plural(linked, "phone")}
            </StatusChip>
          ) : (
            <StatusChip tone="line">Not linked</StatusChip>
          )}
        </span>
        <p className="col-span-2 col-start-2 text-[13px] text-muted">
          {view.canLink
            ? "Otie reads only the groups you pick on each phone, and never posts in them."
            : "You're not a parent in a family on Otie now, so Otie doesn't read these. You can still delete what it saved."}
        </p>
      </div>

      {!view.enabled ? (
        <Banner tone="warn" title="Reading linked WhatsApp is paused for now.">
          Otie isn&rsquo;t reading any groups or linking new phones. You can still unlink and delete
          what it saved.
        </Banner>
      ) : null}

      {view.phones.length > 0 ? (
        <ul className="grid gap-3" aria-label="Linked phones">
          {view.phones.map((p) => (
            <li key={p.id}>
              <Phone
                phone={p}
                base={base}
                view={view}
                busy={busy}
                act={act}
                round={round}
                timeZone={timeZone}
              />
            </li>
          ))}
        </ul>
      ) : null}

      {view.enabled && view.canLink ? (
        <div>
          <LinkButton
            key={`link-${round}`}
            first={view.phones.length === 0}
            childList={view.children}
            busy={busy}
            onLink={(body) => act({ action: "link", ...body }, () => null)}
          />
        </div>
      ) : null}

      <p role="status" aria-live="polite" className="min-h-5 text-[14px] text-ink-2">
        {busy ? "Working…" : message}
      </p>
    </div>
  );
}

/** One linked phone: whose it is, its state, its groups, and what can be done with it. */
function Phone({
  phone: p,
  base,
  view,
  busy,
  act,
  round,
  timeZone,
}: {
  phone: OwnWhatsAppPhone;
  base: string;
  view: OwnWhatsAppView;
  busy: boolean;
  act: Act;
  round: number;
  timeZone: string;
}) {
  const picked = p.chats.filter((c) => c.picked);
  const saved = p.chats.filter((c) => c.picked || c.savedMessages > 0 || c.disconnectedAt);
  const total = p.chats.reduce((n, c) => n + c.savedMessages, 0);
  const end = p.status === "ended" ? ended(p, timeZone) : null;
  const sub = whoseLine(p);
  // The child left or grew up (ADR-0035): not among the family's children now, so no relink.
  const childGone =
    p.whose === "child" && (!p.childName || !view.children.some((c) => c.id === p.childId));
  const canRelink = view.enabled && view.canLink && p.mine && p.status === "ended" && !childGone;

  const chip =
    p.status === "linked" ? (
      <StatusChip tone="ok">
        <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
        {plural(picked.length, "group")}
      </StatusChip>
    ) : p.status === "pairing" ? (
      <StatusChip tone="sky">Linking</StatusChip>
    ) : end && end.chip !== "Unlinked" && end.chip !== "Not linked" ? (
      <StatusChip tone="warn">
        <TriangleAlert aria-hidden className="size-3.5" />
        {end.chip}
      </StatusChip>
    ) : (
      <StatusChip tone="line">{end?.chip ?? "Not linked"}</StatusChip>
    );

  return (
    <section
      aria-label={p.title}
      className="grid gap-3 rounded-[14px] border border-line bg-white p-4"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5">
        <h4 className="flex min-w-0 items-center gap-2 text-[15px] font-semibold">
          <Smartphone aria-hidden className="size-4 shrink-0 text-ink-2" strokeWidth={1.8} />
          <span className="truncate">{p.title}</span>
        </h4>
        <span className="otie-row-end-full row-span-2 justify-self-end">{chip}</span>
        <p className="text-[13px] text-muted">
          {[
            sub,
            p.status === "linked"
              ? picked.length > 0
                ? "Otie reads the groups below"
                : "No groups picked yet, so Otie reads nothing"
              : p.status === "pairing"
                ? "Waiting for the phone"
                : end?.text,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>

      {p.status === "pairing" && p.mine && view.enabled ? (
        <Pairing phone={p} busy={busy} act={act} round={round} />
      ) : null}

      {p.status === "linked" && picked.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label={`Groups Otie reads on ${p.title}`}>
          {picked.map((c) => (
            <li key={c.id}>
              <StatusChip tone="line">{c.name}</StatusChip>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-2.5">
        {view.enabled && view.canLink && p.status === "linked" ? (
          <Link href={`${base}?groups=${p.id}`} scroll={false} className={buttonClass.small}>
            Change groups
          </Link>
        ) : null}
        {canRelink ? (
          <MethodDialog
            key={`relink-${p.id}-${round}`}
            trigger="Link again"
            title={`Link ${p.title} again`}
            busy={busy}
            onPick={(method, number) =>
              act({ action: "relink", linkId: p.id, method, number }, () => null)
            }
          >
            <p>
              Otie picks up the groups it read on this phone where it stopped. Messages from while
              it was unlinked may be missing.
            </p>
          </MethodDialog>
        ) : null}
        {/* Paused mid-pairing, or someone else's pairing: offer the way out here too. */}
        {p.status === "linked" || (p.status === "pairing" && (!view.enabled || !p.mine)) ? (
          <ConfirmDialog
            key={`unlink-${p.id}-${round}`}
            trigger="Unlink"
            triggerClassName={`${buttonClass.quiet} min-h-9 text-[14px] text-danger! hover:text-danger!`}
            title={`Unlink ${p.title}?`}
            confirmLabel="Unlink"
            danger
            action={() =>
              act(
                { action: "unlink", linkId: p.id },
                () => "Unlinked. Otie left that phone's Linked devices.",
              )
            }
          >
            <p>Otie stops reading its groups now and leaves the phone&rsquo;s Linked devices.</p>
            <p>
              What it already saved stays, marked disconnected, until it&rsquo;s deleted here or
              it&rsquo;s 60 days old.
              {p.mine ? " Link it again any time to carry on where it stopped." : ""}
            </p>
          </ConfirmDialog>
        ) : null}
        {total > 0 || p.status === "ended" ? (
          <ConfirmDialog
            key={`del-all-${p.id}-${round}`}
            trigger="Delete"
            triggerClassName={`${buttonClass.quiet} min-h-9 text-[14px] text-danger! hover:text-danger!`}
            title={`Delete everything Otie saved from ${p.title}?`}
            confirmLabel={total > 0 ? "Delete all" : "Delete"}
            danger
            action={() =>
              act(
                { action: "delete", linkId: p.id, chatId: null },
                (o) => `Deleted ${plural(o.deleted ?? 0, "message")}.`,
              )
            }
          >
            <DeleteWords count={total}>
              {p.status === "linked"
                ? " The link and the groups picked stay, and Otie keeps reading them."
                : " The phone leaves this list too."}
            </DeleteWords>
          </ConfirmDialog>
        ) : null}
      </div>

      {saved.length > 0 ? (
        <div className="border-t border-line/70 pt-3">
          <p className="text-[13px] text-muted">
            Saved from its groups. Otie keeps messages for 60 days. Unlinking doesn&rsquo;t delete
            them; deleting does.
          </p>
          <ul className="mt-1">
            {saved.map((c) => (
              <li
                key={c.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-line/70 py-3 first:border-t-0"
              >
                <span className="min-w-0 truncate text-[14px] font-medium">{c.name}</span>
                <span className="row-span-2 self-center">
                  {c.savedMessages > 0 ? (
                    <ConfirmDialog
                      key={`del-${c.id}-${round}`}
                      trigger="Delete"
                      triggerClassName={`${buttonClass.quiet} min-h-9 text-[14px] text-danger! hover:text-danger!`}
                      title={`Delete what Otie saved from ${c.name}?`}
                      confirmLabel="Delete messages"
                      danger
                      action={() =>
                        act(
                          { action: "delete", linkId: p.id, chatId: c.id },
                          (o) => `Deleted ${plural(o.deleted ?? 0, "message")} from ${c.name}.`,
                        )
                      }
                    >
                      <DeleteWords count={c.savedMessages}>
                        {c.picked && !c.disconnectedAt
                          ? " Otie keeps reading new messages in it; take it out of the groups to stop."
                          : ""}
                      </DeleteWords>
                    </ConfirmDialog>
                  ) : null}
                </span>
                <span className="text-[12px] text-muted">{chatState(c, timeZone).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function DeleteWords({ count, children }: { count: number; children: ReactNode }) {
  return (
    <>
      <p>
        {count === 0
          ? "Nothing is saved from it."
          : `Otie deletes ${count === 1 ? "the message" : `the ${count.toLocaleString("en-GB")} messages`} it saved now. ${count === 1 ? "It leaves" : "They leave"} Otie’s backups within 14 days.`}
        {children}
      </p>
      <p>Anything already on a family page stays there.</p>
    </>
  );
}

/** QR or a code; a code needs the number of the WhatsApp being linked. */
function MethodFields({
  method,
  setMethod,
  number,
  setNumber,
  busy,
}: {
  method: "qr" | "code";
  setMethod: (m: "qr" | "code") => void;
  number: string;
  setNumber: (n: string) => void;
  busy: boolean;
}) {
  return (
    <div className="grid gap-3 pt-2">
      <Segmented
        label="How to link"
        name="own-wa-method"
        value={method}
        disabled={busy}
        onChange={(v) => setMethod(v === "code" ? "code" : "qr")}
        options={[
          { value: "qr", label: "Scan a QR code" },
          { value: "code", label: "Type a code" },
        ]}
      />
      {method === "code" ? (
        <label className={labelClass}>
          The phone&rsquo;s WhatsApp number
          <input
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="+65 8123 4567"
            className={`${inputClass} mt-1.5`}
            value={number}
            maxLength={24}
            disabled={busy}
            onChange={(e) => setNumber(e.target.value)}
          />
          <span className="mt-1 block text-[13px] font-normal text-muted">
            With its country code. WhatsApp needs it for the code; Otie keeps it only until the
            phone is linked.
          </span>
        </label>
      ) : null}
    </div>
  );
}

/** A confirm that asks QR or code (and the number for a code): relinking, switching method. */
function MethodDialog({
  trigger,
  title,
  busy,
  start = "qr",
  triggerClassName = buttonClass.small,
  onPick,
  children,
}: {
  trigger: string;
  title: string;
  busy: boolean;
  start?: "qr" | "code";
  triggerClassName?: string;
  onPick: (method: "qr" | "code", number: string | null) => void;
  children?: ReactNode;
}) {
  const [method, setMethod] = useState<"qr" | "code">(start);
  const [number, setNumber] = useState("");
  return (
    <ConfirmDialog
      trigger={trigger}
      triggerClassName={triggerClassName}
      title={title}
      confirmLabel="Link"
      action={() => onPick(method, method === "code" ? number : null)}
    >
      {children}
      <MethodFields
        method={method}
        setMethod={setMethod}
        number={number}
        setNumber={setNumber}
        busy={busy}
      />
    </ConfirmDialog>
  );
}

/**
 * "Link another WhatsApp": whose phone it is (theirs, a child's, someone else's), an optional
 * name, then QR or a code. There is no consent screen (Adarsh, 2026-10-22): linking is optional
 * and the parent does it themself. What Otie reads, the 60 days, the ban risk, and unlink and
 * delete are in the privacy notice and help.
 */
function LinkButton({
  first,
  childList,
  busy,
  onLink,
}: {
  first: boolean;
  childList: Array<{ id: string; name: string }>;
  busy: boolean;
  onLink: (body: {
    method: "qr" | "code";
    whose: "mine" | "child" | "other";
    childId: string | null;
    label: string | null;
    number: string | null;
  }) => void;
}) {
  const [whose, setWhose] = useState<"mine" | "child" | "other">("mine");
  const [childId, setChildId] = useState(childList[0]?.id ?? "");
  const [label, setLabel] = useState("");
  const [method, setMethod] = useState<"qr" | "code">("qr");
  const [number, setNumber] = useState("");
  const child = childList.find((c) => c.id === childId);
  return (
    <ConfirmDialog
      trigger={first ? "Link a WhatsApp" : "Link another WhatsApp"}
      triggerClassName={buttonClass.smallDark}
      title="Link a WhatsApp"
      confirmLabel="Link"
      action={() =>
        onLink({
          method,
          whose,
          childId: whose === "child" ? childId || null : null,
          label: label.trim() || null,
          number: method === "code" ? number : null,
        })
      }
    >
      <p>
        Link any phone you have in hand. Otie shows a QR code to scan, or a code to type, in
        WhatsApp on that phone under Linked devices. Then you pick the groups Otie may read.
      </p>
      <div className="grid gap-3 pt-2">
        <Segmented
          label="Whose phone is it?"
          name="own-wa-whose"
          value={whose}
          disabled={busy}
          onChange={(v) => setWhose(v === "child" ? "child" : v === "other" ? "other" : "mine")}
          options={[
            { value: "mine", label: "Mine" },
            { value: "child", label: "A child's", disabled: childList.length === 0 },
            { value: "other", label: "Someone else's" },
          ]}
        />
        {whose === "child" ? (
          <label className={labelClass}>
            Which child
            <select
              className={`${inputClass} mt-1.5`}
              value={childId}
              disabled={busy}
              onChange={(e) => setChildId(e.target.value)}
            >
              {childList.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-[13px] font-normal text-muted">
              Every parent sees {child ? `${child.name}’s` : "a child’s"} phone and can read the
              groups picked on it. {child?.name ?? "The child"} can&rsquo;t.
            </span>
          </label>
        ) : null}
        <label className={labelClass}>
          Name it (optional)
          <input
            type="text"
            autoComplete="off"
            placeholder={
              whose === "child"
                ? child
                  ? `${child.name}'s phone`
                  : "Child's phone"
                : whose === "other"
                  ? "Work phone"
                  : "My phone"
            }
            className={`${inputClass} mt-1.5`}
            value={label}
            maxLength={40}
            disabled={busy}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
      </div>
      <MethodFields
        method={method}
        setMethod={setMethod}
        number={number}
        setNumber={setNumber}
        busy={busy}
      />
    </ConfirmDialog>
  );
}

/** Waiting for the phone: the QR to scan, or the code to type, from Linked devices. */
function Pairing({
  phone,
  busy,
  act,
  round,
}: {
  phone: OwnWhatsAppPhone;
  busy: boolean;
  act: Act;
  round: number;
}) {
  const qr = phone.method === "qr";
  return (
    <div className="grid gap-3 rounded-[14px] border border-line bg-[#fbfaf8] p-4">
      <p className="text-[14px] text-ink-2">
        On that phone, open WhatsApp, then <b>Settings</b>, <b>Linked devices</b>,{" "}
        <b>Link a device</b>.{" "}
        {qr ? "Scan this code." : "Choose “Link with phone number instead” and type this code."}
      </p>
      {qr && phone.qrSvg ? (
        <div
          role="img"
          aria-label={`QR code to link ${phone.title}`}
          className="size-[220px] max-w-full rounded-[12px] bg-white p-2 [&_svg]:size-full"
          dangerouslySetInnerHTML={{ __html: phone.qrSvg }}
        />
      ) : !qr && phone.pairingCode ? (
        <p className="font-mono text-[28px] font-semibold tracking-[0.18em]" aria-label="Code">
          {phone.pairingCode.slice(0, 4)}-{phone.pairingCode.slice(4)}
        </p>
      ) : (
        <p className="text-[14px] text-muted">Getting a code from WhatsApp…</p>
      )}
      <p className="text-[13px] text-muted">
        The code changes every minute; this updates by itself. It stops after 3 minutes.
      </p>
      <div className="flex flex-wrap gap-2.5">
        {qr ? (
          <MethodDialog
            key={`switch-${phone.id}-${round}`}
            trigger="Type a code instead"
            title="Type a code instead"
            start="code"
            busy={busy}
            onPick={(method, number) =>
              act({ action: "relink", linkId: phone.id, method, number }, () => null)
            }
          />
        ) : (
          <button
            type="button"
            className={buttonClass.small}
            disabled={busy}
            onClick={() =>
              act({ action: "relink", linkId: phone.id, method: "qr", number: null }, () => null)
            }
          >
            Scan a QR code instead
          </button>
        )}
        <button
          type="button"
          className={buttonClass.quiet}
          disabled={busy}
          onClick={() =>
            act({ action: "unlink", linkId: phone.id }, () => "Stopped. Nothing was linked.")
          }
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * "Groups Otie may read" for one phone (`/connections?groups=<phone id>`, prototype
 * `#/connections/groups`): the whole set at once; unpicking stops reading and keeps what was
 * saved. Lists the groups that phone is in; right after linking, Otie may still be listing them.
 */
export function GroupPicker({
  phoneId,
  initial,
  base = "/connections",
}: {
  phoneId: string;
  initial: OwnWhatsAppChat[];
  base?: string;
}) {
  const router = useRouter();
  const [chats, setChats] = useState(initial);
  const [chosen, setChosen] = useState(
    () => new Set(initial.filter((c) => c.picked).map((c) => c.id)),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Right after linking the list may be empty for a few seconds: look again until it isn't.
  useEffect(() => {
    if (chats.length > 0) return;
    let gone = false;
    const timer = setTimeout(async () => {
      const next = await load();
      const phone = next?.phones.find((p) => p.id === phoneId);
      if (!gone && phone) setChats(phone.chats);
    }, 3000);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [chats, phoneId]);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    const r = await send({ action: "pick", linkId: phoneId, chatIds: [...chosen] });
    setBusy(false);
    if (!r.ok) return setMessage(failed(r.reason));
    router.replace(base, { scroll: false });
    router.refresh();
  };

  return (
    <form
      id="own-wa-groups"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {chats.length === 0 ? (
        <p className="text-ink-2" role="status">
          Otie is listing the groups on that phone. This takes a few seconds.
        </p>
      ) : (
        <fieldset disabled={busy} className="grid gap-2">
          <legend className="sr-only">Groups</legend>
          {chats.map((c) => (
            <label
              key={c.id}
              className="flex min-h-12 cursor-pointer items-center gap-3 rounded-control border border-line bg-white px-3 py-2.5 has-checked:border-sky-ink has-checked:bg-sky-sel"
            >
              <input
                type="checkbox"
                name="group"
                value={c.id}
                checked={chosen.has(c.id)}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(c.id);
                  else next.delete(c.id);
                  setChosen(next);
                }}
                className="size-[18px] accent-sky-ink"
              />
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
              {c.size ? (
                <span className="shrink-0 text-[13px] text-muted">
                  {c.size === 1 ? "1 person" : `${c.size} people`}
                </span>
              ) : null}
            </label>
          ))}
        </fieldset>
      )}
      <p className="mt-4 text-[13px] text-muted">
        Class, club, tuition and family groups work best. One-to-one chats aren&rsquo;t offered.
        Taking a group out stops reading it; what Otie saved from it stays until you delete it.
      </p>
      <p role="status" aria-live="polite" className="mt-2 min-h-5 text-[14px] text-danger">
        {message}
      </p>
    </form>
  );
}

/** The picker's footer buttons (the form is in the drawer's body). */
export function GroupPickerFooter({ base = "/connections" }: { base?: string }) {
  return (
    <>
      <button type="submit" form="own-wa-groups" className={`${buttonClass.primary} w-auto!`}>
        Save
      </button>
      <Link href={base} scroll={false} replace className={buttonClass.quiet}>
        Cancel
      </Link>
    </>
  );
}

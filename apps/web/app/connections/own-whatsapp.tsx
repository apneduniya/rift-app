"use client";

import { Check, MessageCircle, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import type { OwnWhatsAppChat, OwnWhatsAppView } from "@/lib/own-whatsapp";
import { ConfirmDialog } from "../_components/confirm-dialog";
import { Segmented } from "../_components/controls";
import { Banner, buttonClass, Notice, StatusChip } from "../_components/ui";

/**
 * "Your own WhatsApp" on Connections (ADR-0030; integration doc N8, N9): a parent links their own
 * WhatsApp as a read-only linked device, picks the groups Otie may read (default none), unlinks
 * (what was saved stays) and deletes saved messages, one group or all, as separate confirmed
 * steps. The first state comes from the server; after that it talks to `/api/own-whatsapp`
 * (GET, and POST one action) and polls only while a pairing is waiting. Every check is the
 * database's; this only draws its answers.
 *
 * Groups, never "chats": one-to-one chats aren't offered (integration doc §6 #9).
 */

const REASON: Record<string, string> = {
  not_allowed: "Only parents can link their own WhatsApp.",
  no_number:
    "Otie doesn't know your WhatsApp number yet. Message Otie from your phone first, then link it.",
  unknown_chat: "That group isn't in your list any more. Reload the page.",
  paused: "Linking is paused for now. Try again later.",
};
const failed = (reason: string | undefined) =>
  (reason && REASON[reason]) ?? "That didn't work. Try again.";

type Outcome = { ok: true; picked?: number; deleted?: number } | { ok: false; reason?: string };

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

/** Why a link ended, in plain words (ADR-0030 "To wire"). */
function ended(view: OwnWhatsAppView, timeZone: string): { chip: string; text: string } {
  const at = view.endedAt ? ` on ${when(view.endedAt, timeZone)}` : "";
  switch (view.endReason) {
    case "other_account":
      return {
        chip: "Not your number",
        text: "That wasn't your own number. Link the WhatsApp on the number you message Otie from.",
      };
    case "forbidden":
      return {
        chip: "WhatsApp refused",
        text: "WhatsApp refused the link. Check your phone, then link again if you want to.",
      };
    case "pair_expired":
      return { chip: "Not linked", text: "Nothing was scanned or typed in time. Try again." };
    case "logged_out":
      return {
        chip: "Unlinked",
        text: `It was logged out from your phone's Linked devices${at}. Otie stopped reading.`,
      };
    case "left_household":
      return {
        chip: "Unlinked",
        text: `It was unlinked when you left your family on Otie${at}. Otie stopped reading.`,
      };
    case "removed":
      return {
        chip: "Unlinked",
        text: `It was unlinked when you were removed from your family on Otie${at}. Otie stopped reading.`,
      };
    default:
      return { chip: "Unlinked", text: `You unlinked it${at}. Otie stopped reading.` };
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

export function OwnWhatsApp({ initial, timeZone }: { initial: OwnWhatsAppView; timeZone: string }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A new key after each confirm closes its dialog (it remounts closed).
  const [round, setRound] = useState(0);

  // Poll while a pairing waits for the phone (ADR-0030: every 2–3 s); on linked, pick groups.
  useEffect(() => {
    if (view.status !== "pairing") return;
    let gone = false;
    const timer = setTimeout(async () => {
      const next = await load();
      if (gone || !next) return;
      setView(next);
      if (next.status === "linked") {
        router.push("/connections?groups=1", { scroll: false });
        router.refresh();
      }
    }, 2500);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [view, router]);

  const act = async (body: object, done: (o: Extract<Outcome, { ok: true }>) => string | null) => {
    setBusy(true);
    setMessage(null);
    const r = await send(body);
    const next = await load();
    if (next) setView(next);
    setBusy(false);
    setRound((n) => n + 1);
    setMessage(r.ok ? done(r) : failed(r.reason));
    router.refresh();
  };

  const picked = view.chats.filter((c) => c.picked);
  const saved = view.chats.filter((c) => c.picked || c.savedMessages > 0 || c.disconnectedAt);
  const total = view.chats.reduce((n, c) => n + c.savedMessages, 0);
  const live = view.status === "linked" || view.status === "pairing";
  const end = view.status === "ended" ? ended(view, timeZone) : null;

  const chip =
    view.status === "linked" ? (
      <StatusChip tone="ok">
        <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
        {plural(picked.length, "group")}
      </StatusChip>
    ) : view.status === "pairing" ? (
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
    <div className="grid gap-4" aria-busy={busy}>
      <div className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1">
        <span
          aria-hidden
          className="row-span-2 grid size-11 place-items-center rounded-[12px] bg-[#efede8] text-ink-2"
        >
          <MessageCircle className="size-5" strokeWidth={1.8} />
        </span>
        <h3 className="min-w-0 font-semibold">Your own WhatsApp</h3>
        <span className="justify-self-end">{chip}</span>
        <p className="col-span-2 col-start-2 text-[13px] text-muted">
          {view.status === "linked"
            ? "Otie reads only the groups you pick and never posts in them."
            : view.status === "pairing"
              ? "Waiting for your phone."
              : end
                ? end.text
                : "Link it so Otie can read class and club groups."}
        </p>
      </div>

      {!view.enabled ? (
        <Banner tone="warn" title="Reading your own WhatsApp is paused for now.">
          Otie isn&rsquo;t reading any groups or linking new phones. You can still unlink and delete
          what it saved.
        </Banner>
      ) : null}

      {view.status === "pairing" && view.enabled ? (
        <Pairing view={view} busy={busy} act={act} />
      ) : null}

      {view.status === "linked" ? (
        picked.length > 0 ? (
          <ul className="flex flex-wrap gap-2" aria-label="Groups Otie reads">
            {picked.map((c) => (
              <li key={c.id}>
                <StatusChip tone="line">{c.name}</StatusChip>
              </li>
            ))}
          </ul>
        ) : (
          <Notice>No groups picked yet, so Otie reads nothing. Pick the ones it may read.</Notice>
        )
      ) : null}

      <div className="flex flex-wrap items-center gap-2.5">
        {view.enabled && !live ? (
          <LinkButton
            key={`link-${round}`}
            again={view.status === "ended"}
            busy={busy}
            onLink={(method) => act({ action: "link", method }, () => null)}
          />
        ) : null}
        {view.enabled && view.status === "linked" ? (
          <Link href="/connections?groups=1" scroll={false} className={buttonClass.small}>
            Change groups
          </Link>
        ) : null}
        {/* Paused mid-pairing: no code is coming, so offer the way out here too. */}
        {view.status === "linked" || (view.status === "pairing" && !view.enabled) ? (
          <ConfirmDialog
            key={`unlink-${round}`}
            trigger="Unlink"
            triggerClassName={`${buttonClass.quiet} min-h-9 text-[14px] text-danger! hover:text-danger!`}
            title="Unlink your WhatsApp?"
            confirmLabel="Unlink"
            danger
            action={() =>
              act({ action: "unlink" }, () => "Unlinked. Otie left your phone's Linked devices.")
            }
          >
            <p>Otie stops reading your groups now and leaves your phone&rsquo;s Linked devices.</p>
            <p>
              What it already saved stays, marked disconnected, until you delete it here or
              it&rsquo;s 60 days old. Link again any time to carry on where it stopped.
            </p>
          </ConfirmDialog>
        ) : null}
      </div>

      {saved.length > 0 ? (
        <section aria-labelledby="own-wa-saved" className="border-t border-line/70 pt-4">
          <h4 id="own-wa-saved" className="text-[14px] font-semibold">
            Saved from your groups
          </h4>
          <p className="mt-0.5 text-[13px] text-muted">
            Otie keeps messages for 60 days. Unlinking doesn&rsquo;t delete them; deleting does.
          </p>
          <ul className="mt-2">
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
                          { action: "delete", chatId: c.id },
                          (o) => `Deleted ${plural(o.deleted ?? 0, "message")} from ${c.name}.`,
                        )
                      }
                    >
                      <DeleteWords count={c.savedMessages}>
                        {c.picked && !c.disconnectedAt
                          ? " Otie keeps reading new messages in it; take it out of your groups to stop."
                          : ""}
                      </DeleteWords>
                    </ConfirmDialog>
                  ) : null}
                </span>
                <span className="text-[12px] text-muted">{chatState(c, timeZone).join(" · ")}</span>
              </li>
            ))}
          </ul>
          {total > 0 ? (
            <ConfirmDialog
              key={`del-all-${round}`}
              trigger="Delete all saved messages"
              triggerClassName={`${buttonClass.small} mt-2 text-danger!`}
              title="Delete everything Otie saved from your WhatsApp?"
              confirmLabel="Delete all"
              danger
              action={() =>
                act(
                  { action: "delete", chatId: null },
                  (o) => `Deleted ${plural(o.deleted ?? 0, "message")}.`,
                )
              }
            >
              <DeleteWords count={total}>
                {view.status === "linked"
                  ? " Your link and the groups you picked stay, and Otie keeps reading them."
                  : ""}
              </DeleteWords>
            </ConfirmDialog>
          ) : null}
        </section>
      ) : null}

      <p role="status" aria-live="polite" className="min-h-5 text-[14px] text-ink-2">
        {busy ? "Working…" : message}
      </p>
    </div>
  );
}

function DeleteWords({ count, children }: { count: number; children: ReactNode }) {
  return (
    <>
      <p>
        Otie deletes {count === 1 ? "the message" : `the ${count.toLocaleString("en-GB")} messages`}{" "}
        it saved now. {count === 1 ? "It leaves" : "They leave"} Otie&rsquo;s backups within 14
        days.{children}
      </p>
      <p>Anything already on a family page stays there.</p>
    </>
  );
}

/**
 * "Link your WhatsApp": the consent first (ADR-0030 §8: what Otie reads, other people's messages
 * kept 60 days, the ban risk, how to unlink and delete), and QR or a code.
 */
function LinkButton({
  again,
  busy,
  onLink,
}: {
  again: boolean;
  busy: boolean;
  onLink: (method: "qr" | "code") => void;
}) {
  const [method, setMethod] = useState<"qr" | "code">("qr");
  return (
    <ConfirmDialog
      trigger={again ? "Link again" : "Link your WhatsApp"}
      triggerClassName={buttonClass.smallDark}
      title="Link your own WhatsApp"
      confirmLabel="I understand, link it"
      action={() => onLink(method)}
    >
      <ul className="list-disc space-y-1.5 pl-5 text-[14px]">
        <li>
          Otie joins as a linked device that only reads. It never sends, reacts, or marks anything
          as read.
        </li>
        <li>
          It reads only the groups you pick, starting with none. One-to-one chats aren&rsquo;t
          offered.
        </li>
        <li>
          Other people&rsquo;s messages in those groups are saved for 60 days, so Otie can answer
          you about them.
        </li>
        <li>
          WhatsApp doesn&rsquo;t allow unofficial apps and can ban a number that uses one. Otie only
          reads, which lowers the risk, but it&rsquo;s your number and your choice.
        </li>
        <li>
          Unlink here or on your phone at any time. What Otie saved stays until you delete it here,
          one group or all.
        </li>
      </ul>
      <div className="pt-2">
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
      </div>
    </ConfirmDialog>
  );
}

/** Waiting for the phone: the QR to scan, or the code to type, from Linked devices. */
function Pairing({
  view,
  busy,
  act,
}: {
  view: OwnWhatsAppView;
  busy: boolean;
  act: (body: object, done: () => string | null) => Promise<void>;
}) {
  const qr = view.method === "qr";
  return (
    <div className="grid gap-3 rounded-[14px] border border-line bg-[#fbfaf8] p-4">
      <p className="text-[14px] text-ink-2">
        On your phone, open WhatsApp, then <b>Settings</b>, <b>Linked devices</b>,{" "}
        <b>Link a device</b>.{" "}
        {qr ? "Scan this code." : "Choose “Link with phone number instead” and type this code."}
      </p>
      {qr && view.qrSvg ? (
        <div
          role="img"
          aria-label="QR code to link your WhatsApp"
          className="size-[220px] max-w-full rounded-[12px] bg-white p-2 [&_svg]:size-full"
          dangerouslySetInnerHTML={{ __html: view.qrSvg }}
        />
      ) : !qr && view.pairingCode ? (
        <p className="font-mono text-[28px] font-semibold tracking-[0.18em]" aria-label="Code">
          {view.pairingCode.slice(0, 4)}-{view.pairingCode.slice(4)}
        </p>
      ) : (
        <p className="text-[14px] text-muted">Getting a code from WhatsApp…</p>
      )}
      <p className="text-[13px] text-muted">
        The code changes every minute; this updates by itself. It stops after 3 minutes.
      </p>
      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          className={buttonClass.small}
          disabled={busy}
          onClick={() => act({ action: "link", method: qr ? "code" : "qr" }, () => null)}
        >
          {qr ? "Type a code instead" : "Scan a QR code instead"}
        </button>
        <button
          type="button"
          className={buttonClass.quiet}
          disabled={busy}
          onClick={() => act({ action: "unlink" }, () => "Stopped. Nothing was linked.")}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * "Groups Otie may read" (`/connections?groups=1`, prototype `#/connections/groups`): the whole
 * set at once; unpicking stops reading and keeps what was saved. Lists the groups the linked
 * phone is in; right after linking, Otie may still be listing them.
 */
export function GroupPicker({ initial }: { initial: OwnWhatsAppChat[] }) {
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
      if (!gone && next) setChats(next.chats);
    }, 3000);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [chats]);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    const r = await send({ action: "pick", chatIds: [...chosen] });
    setBusy(false);
    if (!r.ok) return setMessage(failed(r.reason));
    router.replace("/connections", { scroll: false });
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
          Otie is listing the groups on your phone. This takes a few seconds.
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
export function GroupPickerFooter() {
  return (
    <>
      <button type="submit" form="own-wa-groups" className={`${buttonClass.primary} w-auto`}>
        Save
      </button>
      <Link href="/connections" scroll={false} replace className={buttonClass.quiet}>
        Cancel
      </Link>
    </>
  );
}

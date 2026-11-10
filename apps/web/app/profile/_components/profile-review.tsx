"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { CandidateItem, ProfileView } from "@/lib/profile";
import {
  actionsClass,
  buttonClass,
  Group,
  Notice,
  StatusChip,
  Waiting,
} from "../../_components/ui";
import { Switch } from "../../_components/controls";
import { reviewItem, scanAgain } from "../actions";
import { ItemEdit } from "./item-edit";

const POLL_MS = 2500;

/**
 * "Here is what I learned" (MVP scope Flow A step 5, ADR-0023): live progress while the scan
 * runs, then what it found, each with where it was found and Yes / Edit / Remove, and the
 * suggested automations with on/off. Nothing is saved or shared until Save.
 */
export function ProfileReview({
  view,
  onSave,
  onSkip,
  saveLabel,
}: {
  view: ProfileView;
  onSave: (switches: Record<string, boolean>) => Promise<void>;
  onSkip?: () => Promise<void>;
  saveLabel: string;
}) {
  const router = useRouter();
  const scan = view.scan;
  const scanning =
    scan !== null &&
    (scan.status === "queued" || scan.status === "reading" || scan.status === "extracting") &&
    !scan.stale &&
    !scan.needsOwnPlan;

  // Poll while the scan runs: the server component re-reads the progress on each refresh.
  useEffect(() => {
    if (!scanning) return;
    const t = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [scanning, router]);

  // Only what the person changed; a suggestion that appears when the read finishes starts at its
  // default, and Save sends every shown one.
  const [changed, setSwitches] = useState<Record<string, boolean>>({});
  const switches = Object.fromEntries(
    view.automations.map((a) => [a.slug, changed[a.slug] ?? a.on]),
  );
  const [pending, start] = useTransition();
  const hasItems = view.family.length + view.about.length > 0;

  return (
    <>
      <ScanStatus view={view} scanning={scanning} />

      {view.family.length > 0 && <ItemList id="family" title="Your family" items={view.family} />}
      {view.about.length > 0 && <ItemList id="about" title="About you" items={view.about} />}
      {hasItems && (
        <p className="mt-3 text-[13px] text-muted">
          Only you see this. Nothing is saved or shared with your family until you say yes and save.
        </p>
      )}

      <section aria-labelledby="suggested" className="otie-in mt-8">
        <h2 id="suggested" className="text-[17px] font-semibold">
          Suggested for you
        </h2>
        <p className="mt-1 text-[14px] text-muted">
          {view.moreToSuggest
            ? "More appear here once I've read your mail, based on what I find."
            : "Picked from what I found. They run on your own AI plan and only message you."}
        </p>
        <Group as="ul" className="mt-3">
          {view.automations.map((a) => {
            const id = `auto-${a.slug}`;
            return (
              <li key={a.slug} className="flex items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="text-[16px] leading-snug font-semibold">{a.name}</p>
                  <p className="text-[14px] text-muted">{a.description}</p>
                </div>
                <Switch
                  id={id}
                  label={a.name}
                  checked={switches[a.slug] ?? a.on}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setSwitches((s) => ({ ...s, [a.slug]: on }));
                  }}
                />
              </li>
            );
          })}
        </Group>
      </section>

      <div className={actionsClass}>
        <button
          type="button"
          className={buttonClass.primary}
          disabled={pending}
          onClick={() => start(() => onSave(switches))}
        >
          {saveLabel}
        </button>
        {onSkip && (
          <button
            type="button"
            className={`${buttonClass.quiet} mt-2 w-full`}
            disabled={pending}
            onClick={() => start(onSkip)}
          >
            {scanning ? "Carry on, I'll look later" : "Skip for now"}
          </button>
        )}
      </div>
    </>
  );
}

function ScanStatus({ view, scanning }: { view: ProfileView; scanning: boolean }) {
  const scan = view.scan;
  const [pending, start] = useTransition();
  const retry = (
    <button
      type="button"
      className={`${buttonClass.small} mt-3`}
      disabled={pending}
      onClick={() => start(scanAgain)}
    >
      Scan again
    </button>
  );
  if (!scan)
    return (
      <Notice tone="info" className="mt-8">
        Otie hasn&rsquo;t read your mail yet.
        <br />
        {retry}
      </Notice>
    );
  // Waiting for a plan of their own, not for time: no spinner, no promise (OT-057).
  if (scan.needsOwnPlan)
    return (
      <Notice tone="info" className="mt-8">
        Otie reads your mail only on your own AI plan, so it hasn&rsquo;t read yours. Connect Claude
        or ChatGPT in Settings and it reads them then, or carry on and add your family by hand.
      </Notice>
    );
  const counts = `${scan.mailsRead} ${scan.mailsRead === 1 ? "mail" : "mails"} and ${scan.eventsRead} calendar ${scan.eventsRead === 1 ? "event" : "events"}`;
  if (scanning)
    return (
      <div className="mt-8 rounded-xl bg-subtle px-4 py-3">
        <Waiting>
          {scan.status === "queued"
            ? "Getting ready to read your mail and calendars…"
            : scan.status === "reading"
              ? `Reading the last 90 days: ${counts} so far…`
              : `Read ${counts}. Your AI is finding your family…`}
        </Waiting>
        <p className="mt-2 text-[13px] text-muted">
          This takes a few minutes. You can carry on and come back: Home will say when it&rsquo;s
          ready.
        </p>
      </div>
    );
  if (scan.stale || scan.status === "failed")
    return (
      <Notice className="mt-8">
        {scan.stale
          ? "This is taking longer than it should."
          : "Otie couldn't finish reading your mail."}{" "}
        Try again, or carry on and add your family by hand.
        <br />
        {retry}
      </Notice>
    );
  if (view.family.length + view.about.length === 0)
    return (
      <Notice tone="info" className="mt-8">
        Otie read {counts} and found nothing clear enough to suggest. You can add your family on the
        next steps.
      </Notice>
    );
  return <p className="mt-3 text-[14px] text-muted">From {counts}.</p>;
}

function ItemList({ id, title, items }: { id: string; title: string; items: CandidateItem[] }) {
  return (
    <section aria-labelledby={id} className="mt-8">
      <h2 id={id} className="text-[17px] font-semibold">
        {title}
      </h2>
      <Group as="ul" className="mt-3">
        {items.map((i) => (
          <Item key={i.id} item={i} />
        ))}
      </Group>
    </section>
  );
}

function Item({ item }: { item: CandidateItem }) {
  const [editing, setEditing] = useState(false);
  const [pending, start] = useTransition();
  const act = (action: "confirm" | "remove" | "undo") =>
    start(async () => {
      await reviewItem(item.id, action);
    });
  const removed = item.status === "removed";
  return (
    <li className="p-4">
      <div className="flex items-start gap-3">
        <div className={`min-w-0 flex-1 ${removed ? "text-muted line-through" : ""}`}>
          <p className="text-[16px] leading-snug font-semibold">{item.name}</p>
          {item.line && <p className="text-[14px] text-ink">{item.line}</p>}
          <p className="text-[13px] text-muted">{item.sources}</p>
        </div>
        {item.saved ? (
          <StatusChip>Saved</StatusChip>
        ) : item.status === "confirmed" ? (
          <StatusChip>Yes</StatusChip>
        ) : null}
      </div>
      {!item.saved && !editing && (
        <div className="mt-2 flex flex-wrap gap-2">
          {item.status === "proposed" && (
            <button
              type="button"
              className={buttonClass.small}
              disabled={pending}
              onClick={() => act("confirm")}
              aria-label={`Yes, ${item.name} is right`}
            >
              Yes
            </button>
          )}
          {!removed && (
            <button
              type="button"
              className={buttonClass.small}
              disabled={pending}
              onClick={() => setEditing(true)}
              aria-label={`Edit ${item.name}`}
            >
              Edit
            </button>
          )}
          {removed || item.status === "confirmed" ? (
            <button
              type="button"
              className={buttonClass.quiet}
              disabled={pending}
              onClick={() => act("undo")}
              aria-label={`Undo for ${item.name}`}
            >
              Undo
            </button>
          ) : (
            <button
              type="button"
              className={buttonClass.quiet}
              disabled={pending}
              onClick={() => act("remove")}
              aria-label={`Remove ${item.name}`}
            >
              Remove
            </button>
          )}
        </div>
      )}
      {editing && <ItemEdit id={item.id} details={item.details} onDone={() => setEditing(false)} />}
    </li>
  );
}

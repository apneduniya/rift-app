"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { WeekCard } from "@/lib/week";
import { ConfirmDialog } from "../../../_components/confirm-dialog";
import { buttonClass } from "../../../_components/ui";
import { makeItemPrivate } from "../actions";

/**
 * "Make private" on a family item on the viewer's own calendar (ADR-0022 amendment, 2026-10-21):
 * a confirm that says what happens, then the toolhost does it as the viewer. The confirm is
 * worded from how that calendar is shared: on a busy/free calendar the family sees "busy" again;
 * on one shared as family items they still see it in full. Open asks for it are cancelled (the
 * database expires them), and the person who had it before the handover gets one line in their
 * own chat if they have messaged Otie (Adarsh, 2026-10-22). Portal only: the chat can't do this.
 */
export function MakePrivate({ card }: { card: WeekCard }) {
  const router = useRouter();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  // A new key after each try closes the dialog (it remounts closed).
  const [attempt, setAttempt] = useState(0);
  if (result?.ok)
    return (
      <p role="status" aria-live="polite" className="text-[14px] font-medium text-ok">
        {result.message}
      </p>
    );
  const sees =
    card.calendarSharing === "family_items"
      ? "That calendar shares family items, so your family still sees it in full. It stops being a family item: if you later share that calendar as busy or free only, they'll see it as busy."
      : card.calendarSharing === "busy_free"
        ? "Your family sees it as busy again, like the rest of that calendar, and it can't be handed over."
        : "Your family sees it the way that calendar is shared again: as busy, if it shares busy or free only.";
  return (
    <div>
      <ConfirmDialog
        key={attempt}
        trigger="Make private"
        triggerClassName={buttonClass.small}
        title={`Make “${card.title}” private?`}
        confirmLabel="Make it private"
        action={async () => {
          const r = await makeItemPrivate(card.id);
          setResult(r);
          setAttempt((n) => n + 1);
          // Show the answer first; then the page catches up (the badge goes).
          if (r.ok) setTimeout(() => router.refresh(), 2500);
        }}
      >
        <p>{sees}</p>
        <p>
          Any open asks to hand it over are cancelled. If whoever had it before has messaged Otie,
          Otie tells them in their own chat. A later handover makes it a family item again.
        </p>
      </ConfirmDialog>
      <p role="status" aria-live="polite" className="mt-2 min-h-5 text-[14px] text-ink-2">
        {result?.message}
      </p>
    </div>
  );
}

"use client";

import { Undo2 } from "lucide-react";
import { useState, useTransition } from "react";
import { buttonClass } from "../_components/ui";
import { answerApproval, undoAction } from "./actions";

/**
 * Yes / No for one approval. Disabled while the answer is on its way, so one tap is one answer;
 * the server makes a second tap (or a yes in chat) harmless anyway.
 *
 * `layout`: `stack` (two full-width buttons, the default), `inline` (No then Yes on the right of
 * an Approvals card, prototype `.ap-f`) or `compact` (small buttons on Home, prototype
 * `.mini-ap`).
 */
export function AnswerButtons({
  id,
  yesLabel = "Yes",
  layout = "stack",
}: {
  id: string;
  yesLabel?: string;
  layout?: "stack" | "inline" | "compact";
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const answer = (a: "yes" | "no") =>
    start(async () => {
      const r = await answerApproval(id, a);
      setMessage(r.message);
    });
  const status = (
    <p
      role="status"
      aria-live="polite"
      className={`min-h-5 text-[14px] text-muted ${layout === "stack" ? "mt-2" : ""}`}
    >
      {pending ? "Sending your answer…" : message}
    </p>
  );
  if (layout !== "stack") {
    const small = layout === "compact";
    return (
      <div className={small ? "flex flex-col gap-1.5" : "flex flex-col items-end gap-1.5"}>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className={small ? buttonClass.small : `${buttonClass.secondary} w-auto! min-h-11`}
            disabled={pending}
            onClick={() => answer("no")}
          >
            No
          </button>
          <button
            type="button"
            className={small ? buttonClass.smallDark : `${buttonClass.primary} w-auto! min-h-11`}
            disabled={pending}
            onClick={() => answer("yes")}
          >
            {yesLabel}
          </button>
        </div>
        {status}
      </div>
    );
  }
  return (
    <div className="mt-4">
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          className={buttonClass.primary}
          disabled={pending}
          onClick={() => answer("yes")}
        >
          {yesLabel}
        </button>
        <button
          type="button"
          className={buttonClass.secondary}
          disabled={pending}
          onClick={() => answer("no")}
        >
          No
        </button>
      </div>
      {status}
    </div>
  );
}

/** Undo for one recorded action (shown only while undo is possible). */
export function UndoButton({ id, label }: { id: string; label: string }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="flex shrink-0 flex-col items-end">
      <button
        type="button"
        className={buttonClass.link}
        disabled={pending}
        aria-label={`Undo: ${label}`}
        onClick={() =>
          start(async () => {
            const r = await undoAction(id);
            // "Undone." shows as the row's chip; anything else (a yes needed first) is said here.
            setMessage(r.ok && r.message === "Undone." ? null : r.message);
          })
        }
      >
        <Undo2 aria-hidden className="size-4" />
        {pending ? "Undoing…" : "Undo"}
      </button>
      {message && (
        <span role="status" className="mt-1 max-w-[220px] text-right text-[13px] text-warn">
          {message}
        </span>
      )}
    </span>
  );
}

"use client";

import { useState, useTransition } from "react";
import { buttonClass } from "../_components/ui";
import { answerApproval, undoAction } from "./actions";

/**
 * Yes / No for one approval. Disabled while the answer is on its way, so one tap is one answer;
 * the server makes a second tap (or a yes in chat) harmless anyway.
 */
export function AnswerButtons({ id, yesLabel = "Yes" }: { id: string; yesLabel?: string }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const answer = (a: "yes" | "no") =>
    start(async () => {
      const r = await answerApproval(id, a);
      setMessage(r.message);
    });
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
      <p role="status" aria-live="polite" className="mt-2 min-h-5 text-[14px] text-muted">
        {pending ? "Sending your answer…" : message}
      </p>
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
        className={buttonClass.small}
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

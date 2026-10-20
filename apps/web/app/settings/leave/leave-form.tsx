"use client";

import { useActionState } from "react";
import { buttonClass, Notice } from "../../_components/ui";
import { leave, type LeaveState } from "../actions";

/** The one button that leaves (or hands over and leaves, or closes). Works without script. */
export function LeaveForm({ label, newAdmin }: { label: string; newAdmin: string | null }) {
  const [state, action, pending] = useActionState<LeaveState, FormData>(leave, { error: null });
  return (
    <form action={action} className="contents">
      <input type="hidden" name="newAdmin" value={newAdmin ?? ""} />
      {state.error && (
        <Notice role="alert" className="order-first basis-full">
          {state.error}
        </Notice>
      )}
      <button type="submit" className={buttonClass.smallDanger} disabled={pending}>
        {pending ? "Leaving…" : label}
      </button>
    </form>
  );
}

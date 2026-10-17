"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { buttonClass, StatusChip } from "../_components/ui";
import { shareConnection, sharePlan } from "./actions";

/**
 * One connected address (flow E7 step 1): its apps, status, what the family sees (saved at once),
 * Reconnect when it needs it, and Remove, which opens the confirm screen.
 */
export function ConnectionRow({
  account,
  apps,
  status,
  sharing,
  reconnect,
}: {
  account: string;
  apps: string;
  status: "ok" | "needs_reauth" | "revoked";
  sharing: "family_items" | "busy_free";
  reconnect: string;
}) {
  const [value, setValue] = useState(sharing);
  const [pending, start] = useTransition();
  const id = `sharing-${account.replace(/\W/g, "-")}`;
  return (
    <li className="p-4">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base leading-snug font-medium">{account}</p>
          <p className="text-[14px] leading-snug text-muted">{apps}</p>
        </div>
        {status === "ok" ? (
          <StatusChip>
            <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
            Connected
          </StatusChip>
        ) : (
          <a
            href={`/api/apps/connect?another=1&app=${reconnect}`}
            className={buttonClass.small}
            aria-label={`Reconnect ${account}`}
          >
            Reconnect
          </a>
        )}
      </div>
      <label htmlFor={id} className="mt-3 block text-[14px] text-muted">
        What the family sees
      </label>
      <select
        id={id}
        value={value}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.value === "family_items" ? "family_items" : "busy_free";
          setValue(next);
          start(async () => {
            await shareConnection(account, next);
          });
        }}
        className="mt-1 block min-h-11 w-full rounded-xl border border-line-strong bg-white px-3 text-[15px]"
      >
        <option value="family_items">Family items (school, pickups, trips)</option>
        <option value="busy_free">Busy or free only</option>
      </select>
      <Link
        href={`/connections/remove?account=${encodeURIComponent(account)}`}
        className="mt-2 inline-flex min-h-11 items-center text-[15px] font-medium text-danger underline-offset-4 hover:underline"
        aria-label={`Remove ${account}`}
      >
        Remove
      </Link>
    </li>
  );
}

/** "Share with my family" for one of a parent's own plans (ADR-0005, ADR-0021). */
export function PlanShareToggle({
  planId,
  shared,
  name,
}: {
  planId: string;
  shared: boolean;
  name: string;
}) {
  const [on, setOn] = useState(shared);
  const [pending, start] = useTransition();
  const [error, setError] = useState(false);
  return (
    <div className="mt-3">
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
        <span className="text-[15px]">Share {name} with my family</span>
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={pending}
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next);
            setError(false);
            start(async () => {
              if (!(await sharePlan(planId, next))) {
                setOn(!next);
                setError(true);
              }
            });
          }}
          className="size-5 accent-[var(--color-ink)]"
        />
      </label>
      {error && (
        <p role="alert" className="text-[14px] text-danger">
          That didn&rsquo;t save. Try again.
        </p>
      )}
    </div>
  );
}

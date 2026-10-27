"use client";

import { Check, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Segmented, Switch } from "../_components/controls";
import { buttonClass, StatusChip } from "../_components/ui";
import { shareConnection, sharePlan } from "./actions";

/**
 * One connected address (flow E7 step 1; prototype `.acct`): its provider, apps and status, what
 * the family sees (saved at once), Reconnect when it needs it, and Remove, which opens the confirm
 * page.
 */
export function ConnectionRow({
  account,
  provider,
  apps,
  status,
  sharing,
  reconnect,
}: {
  account: string;
  provider: string;
  apps: string;
  status: "ok" | "needs_reauth" | "revoked";
  sharing: "family_items" | "busy_free";
  reconnect: string;
}) {
  const [value, setValue] = useState(sharing);
  const [pending, start] = useTransition();
  const [error, setError] = useState(false);
  return (
    <li className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1.5 border-t border-line/70 py-4 first:border-t-0 first:pt-1">
      <span
        aria-hidden
        className="row-span-2 grid size-11 place-items-center rounded-[12px] bg-[#efede8] font-bold text-ink-2"
      >
        {provider.slice(0, 1)}
      </span>
      <p className="min-w-0 font-semibold tab:truncate">{account}</p>
      <span className="otie-row-end col-start-3 row-start-1 justify-self-end">
        {status === "ok" ? (
          <StatusChip tone="ok">
            <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
            Connected
          </StatusChip>
        ) : (
          <StatusChip tone={status === "revoked" ? "bad" : "warn"}>
            <TriangleAlert aria-hidden className="size-3.5" />
            {status === "revoked" ? "Disconnected" : "Sign in again"}
          </StatusChip>
        )}
      </span>
      <p className="col-span-2 col-start-2 text-[13px] text-muted">
        {provider} · {apps}
      </p>
      <div className="col-span-2 col-start-2 mt-2 flex flex-wrap items-center gap-2.5">
        <Segmented
          label={`What the family sees from ${account}`}
          name={`sharing-${account}`}
          value={value}
          disabled={pending}
          onChange={(v) => {
            const next = v === "family_items" ? "family_items" : "busy_free";
            const before = value;
            setValue(next);
            setError(false);
            start(async () => {
              if (!(await shareConnection(account, next))) {
                setValue(before);
                setError(true);
              }
            });
          }}
          options={[
            { value: "family_items", label: "Family items" },
            { value: "busy_free", label: "Busy or free only" },
          ]}
        />
        {status !== "ok" ? (
          <a
            href={`/api/apps/connect?another=1&app=${reconnect}`}
            className={buttonClass.smallDark}
            aria-label={`Reconnect ${account}`}
          >
            Reconnect
          </a>
        ) : null}
        <Link
          href={`/connections/remove?account=${encodeURIComponent(account)}`}
          className={`${buttonClass.quiet} min-h-9 text-[14px]`}
          aria-label={`Remove ${account}`}
        >
          Remove
        </Link>
        {error ? (
          <p role="alert" className="basis-full text-[14px] text-danger">
            That didn&rsquo;t save. Try again.
          </p>
        ) : null}
      </div>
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
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-3.5">
      <span>
        <b className="block font-semibold">Share with my family</b>
        <span className="block text-[13px] text-muted">
          People in your family without a plan of their own can use it.
        </span>
      </span>
      <Switch
        label={`Share ${name} with my family`}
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
      />
      {error && (
        <p role="alert" className="basis-full text-[14px] text-danger">
          That didn&rsquo;t save. Try again.
        </p>
      )}
    </div>
  );
}

"use client";

import { CalendarDays } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import type { SchoolSettingsChild } from "@/lib/school";
import {
  buttonClass,
  Card,
  inputClass,
  labelClass,
  Notice,
  StatusChip,
} from "../../_components/ui";
import { addSchoolLink, removeSchoolLink, type SchoolLinkState } from "../school-actions";

/**
 * "School" in Family settings (parents only, ADR-0024): each child's School page and the calendar
 * links Otie reads for it. A link is pasted once; Otie reads it every day with no password. Only
 * the site's name is shown afterwards: the link itself is a secret.
 */
export function SchoolLinks({ kids }: { kids: SchoolSettingsChild[] }) {
  return (
    <Card id="school" title="School" meta="Calendar links">
      <p className="text-[14px] text-ink-2">
        If the school gives a calendar link (ManageBac, Toddle, Canvas, Brightspace, Blackboard),
        paste it here once. Otie reads it every day. No password.
      </p>
      <div className="mt-2 divide-y divide-line/70">
        {kids.map((c) => (
          <ChildLinks key={c.id} child={c} />
        ))}
      </div>
    </Card>
  );
}

function ChildLinks({ child }: { child: SchoolSettingsChild }) {
  const [state, action, pending] = useActionState<SchoolLinkState, FormData>(addSchoolLink, {
    ok: true,
    message: null,
  });
  return (
    <div className="py-4 last:pb-0">
      <div className="flex items-center gap-3">
        <CalendarDays aria-hidden className="size-5 text-muted" strokeWidth={1.8} />
        <h3 className="min-w-0 flex-1 text-base font-semibold">{child.name}</h3>
        <Link className={buttonClass.small} href={`/p/school/${child.key}`}>
          School page
        </Link>
      </div>
      {child.feeds.map((f) => (
        <div
          key={f.id}
          className="mt-2 flex items-center gap-3 rounded-[12px] bg-subtle py-2 pr-1 pl-3.5"
        >
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] text-ink">{f.host} calendar</p>
            <p className="text-[13px] text-muted">{f.status}</p>
          </div>
          {f.failing && <StatusChip tone="warn">Not read</StatusChip>}
          <form action={removeSchoolLink}>
            <input type="hidden" name="feed" value={f.id} />
            <button
              type="submit"
              className={buttonClass.quiet}
              aria-label={`Remove ${f.host} calendar`}
            >
              Remove
            </button>
          </form>
        </div>
      ))}
      <form action={action} className="mt-3 space-y-2">
        <input type="hidden" name="child" value={child.id} />
        <label className={labelClass} htmlFor={`url-${child.id}`}>
          Add a calendar link for {child.name}
        </label>
        <input
          id={`url-${child.id}`}
          name="url"
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="webcal:// or https://"
          required
          className={inputClass}
          aria-invalid={state.ok ? undefined : true}
        />
        {state.message && (
          <Notice tone={state.ok ? "info" : "warn"} className="mt-2">
            {state.message}
          </Notice>
        )}
        <button type="submit" disabled={pending} className={`${buttonClass.small} mt-1`}>
          {pending ? "Saving…" : "Save link"}
        </button>
      </form>
    </div>
  );
}

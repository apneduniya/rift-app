"use client";

import { type ReactNode, useState } from "react";
import type { WeekPerson } from "@/lib/week";
import { MemberAvatar } from "../../../_components/ui";
import { MAX_FILTER } from "./colour";

/**
 * "Show items for" (prototype `.toolbar .pf`): pressed buttons, one per person who owns
 * something this week. Turning someone off dims their items (they stay in place, so the week
 * keeps its shape). Pure view state over the server-rendered week: the wrapper carries
 * `data-hide-<n>` attributes and each item has the static class for its owner's index (`dimFor`
 * in colour.ts).
 */
export function WeekFilter({
  people,
  children,
}: {
  /** Everyone in the family, in the page's order (the index is the class above). */
  people: Array<WeekPerson & { owns: boolean }>;
  children: ReactNode;
}) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const attrs: Record<string, string> = {};
  for (const [n, p] of people.entries())
    if (n < MAX_FILTER && hidden.has(p.id)) attrs[`data-hide-${n}`] = "";
  return (
    <div className="group/wk" {...attrs}>
      <div className="mt-4.5 mb-3.5 flex flex-wrap items-center gap-2.5">
        <div role="group" aria-label="Show items for" className="flex flex-wrap gap-2">
          {people.map((p, n) =>
            p.owns && n < MAX_FILTER ? (
              <button
                key={p.id}
                type="button"
                aria-pressed={!hidden.has(p.id)}
                onClick={() =>
                  setHidden((h) => {
                    const next = new Set(h);
                    if (next.has(p.id)) next.delete(p.id);
                    else next.add(p.id);
                    return next;
                  })
                }
                className="otie-hit inline-flex min-h-9 items-center gap-2 rounded-full border border-line bg-white py-0 pr-3 pl-1.5 text-[14px] font-semibold transition-[opacity,background-color] duration-150 aria-[pressed=false]:bg-transparent aria-[pressed=false]:opacity-45"
              >
                <MemberAvatar name={p.name} colour={p.colour} size="sm" />
                {p.name}
              </button>
            ) : null,
          )}
        </div>
        <span className="ml-auto text-[13px] text-muted">One owner per item, in their colour.</span>
      </div>
      {children}
    </div>
  );
}

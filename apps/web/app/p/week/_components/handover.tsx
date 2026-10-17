"use client";

import { ArrowLeftRight, Hand } from "lucide-react";
import { useState, useTransition } from "react";
import type { WeekCard, WeekPerson } from "@/lib/week";
import { buttonClass } from "../../../_components/ui";
import { handOver } from "../actions";

/**
 * "Give to …" and "I'll take it" on one item: the same handover as in chat. The other person is
 * asked in their own chat and becomes the owner when they say yes (a child profile directly).
 * Disabled while it's on its way, so one tap is one ask (the server ignores a repeat anyway).
 */
export function Handover({ card, people }: { card: WeekCard; people: WeekPerson[] }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const me = people.find((p) => p.me);
  const others = people.filter((p) => p.id !== card.owner.id && !p.me);
  const [to, setTo] = useState(others[0]?.id ?? "");
  const ask = (member: string) =>
    start(async () => {
      const r = await handOver(card.id, member);
      setMessage(r.message);
    });
  if (!me || (!card.canTake && !(card.canGive && others.length > 0))) return null;
  return (
    <div className="mt-2 text-[14px]">
      <div className="flex flex-wrap items-center gap-2">
        {card.canTake && (
          <button
            type="button"
            className={buttonClass.small}
            disabled={pending}
            onClick={() => ask(me.id)}
          >
            <Hand aria-hidden className="size-4" />
            I&rsquo;ll take it
          </button>
        )}
        {card.canGive && others.length > 0 && (
          <details>
            <summary className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 font-medium text-ink">
              <ArrowLeftRight aria-hidden className="size-4" />
              Give to someone else
            </summary>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor={`to-${card.id}`}>
                Who takes {card.title}
              </label>
              <select
                id={`to-${card.id}`}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="min-h-11 rounded-lg border border-line-strong bg-white px-3 text-[15px]"
              >
                {others.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={buttonClass.small}
                disabled={pending || !to}
                onClick={() => ask(to)}
              >
                {others.find((p) => p.id === to)?.role === "child_profile" ? "Give it" : "Ask them"}
              </button>
            </div>
          </details>
        )}
      </div>
      <p role="status" aria-live="polite" className="mt-1 min-h-5 text-[13px] text-muted">
        {pending ? "Asking…" : message}
      </p>
    </div>
  );
}

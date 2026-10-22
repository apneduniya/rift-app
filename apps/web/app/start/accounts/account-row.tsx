"use client";

import { Check } from "lucide-react";
import { useState, useTransition } from "react";
import { buttonClass, StatusChip } from "../../_components/ui";
import { shareAccount } from "../actions";

/**
 * One connected address: its apps, status, reconnect, and what the family sees from it ("family
 * items" or "busy or free only"; busy or free by default). Saved at once.
 */
export function AccountRow({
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
  reconnect: string | null;
}) {
  const [value, setValue] = useState(sharing);
  const [pending, start] = useTransition();
  const id = `sharing-${account.replace(/\W/g, "-")}`;
  return (
    <li className="rounded-option border border-line bg-white p-4">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] leading-snug font-semibold">{account}</p>
          <p className="text-[14px] leading-snug text-muted">{apps}</p>
        </div>
        {status === "ok" ? (
          <StatusChip>
            <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
            Connected
          </StatusChip>
        ) : (
          <a
            href={`/api/apps/connect?another=1&app=${reconnect ?? "gmail"}`}
            className={buttonClass.small}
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
            await shareAccount(account, next);
          });
        }}
        className="mt-1 block min-h-11 w-full rounded-control border border-line-strong bg-white px-3 text-[15px] hover:border-ink/30"
      >
        <option value="family_items">Family items (school, pickups, trips)</option>
        <option value="busy_free">Busy or free only</option>
      </select>
    </li>
  );
}

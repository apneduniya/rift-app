"use client";

import type { ProfileDetails } from "@rift/core";
import { useState, useTransition } from "react";
import { buttonClass, inputClass, labelClass } from "../../_components/ui";
import { editItem } from "../actions";

type Field = { key: string; label: string; type?: "number" | "date"; hint?: string };

/** The fields a person can correct, per kind (the server validates them again). */
const FIELDS: Record<ProfileDetails["kind"], Field[]> = {
  child: [
    { key: "name", label: "Name" },
    { key: "age", label: "Age", type: "number" },
    { key: "school_level", label: "School level", hint: "e.g. Sec 2, P5, K2" },
    { key: "school", label: "School" },
    { key: "platforms", label: "School platforms", hint: "Separate with commas" },
  ],
  partner: [{ key: "name", label: "Name" }],
  helper: [
    { key: "name", label: "Name" },
    { key: "role", label: "Role", hint: "e.g. helper, nanny, driver" },
  ],
  school: [
    { key: "name", label: "School" },
    { key: "for", label: "For" },
  ],
  platform: [
    { key: "name", label: "Platform" },
    { key: "for", label: "For" },
  ],
  work: [
    { key: "name", label: "Where you work" },
    { key: "role", label: "Your role" },
  ],
  regular_event: [
    { key: "name", label: "What" },
    { key: "when", label: "When", hint: "e.g. Tue and Thu 4pm" },
    { key: "for", label: "For" },
  ],
  key_contact: [
    { key: "name", label: "Name" },
    { key: "role", label: "Who they are", hint: "e.g. maths tutor, clinic" },
    { key: "for", label: "For" },
  ],
  upcoming_date: [
    { key: "name", label: "What" },
    { key: "date", label: "Date", type: "date" },
    { key: "for", label: "For" },
  ],
};

function initial(details: ProfileDetails, key: string): string {
  const v = (details as Record<string, unknown>)[key];
  if (Array.isArray(v)) return v.join(", ");
  return v === undefined || v === null ? "" : String(v);
}

/** The edited details: blanks left out, numbers and lists parsed. */
function build(kind: ProfileDetails["kind"], values: Record<string, string>): object {
  const out: Record<string, unknown> = { kind };
  for (const f of FIELDS[kind]) {
    const raw = (values[f.key] ?? "").trim();
    if (!raw) continue;
    if (f.key === "platforms")
      out[f.key] = raw
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
    else if (f.type === "number") out[f.key] = Number(raw);
    else out[f.key] = raw;
  }
  return out;
}

export function ItemEdit({
  id,
  details,
  onDone,
}: {
  id: string;
  details: ProfileDetails;
  onDone: () => void;
}) {
  const fields = FIELDS[details.kind];
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, initial(details, f.key)])),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="mt-3 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          if (await editItem(id, build(details.kind, values))) onDone();
          else setError("Check the fields: a name is needed, and dates look like 2026-11-03.");
        });
      }}
    >
      {fields.map((f) => {
        const inputId = `${id}-${f.key}`;
        return (
          <div key={f.key}>
            <label htmlFor={inputId} className={labelClass}>
              {f.label}
            </label>
            <input
              id={inputId}
              type={f.type ?? "text"}
              {...(f.type === "number" ? { min: 0, max: 25 } : { maxLength: 80 })}
              required={
                f.key === "name" ||
                f.key === "when" ||
                f.key === "date" ||
                (f.key === "role" && details.kind === "key_contact")
              }
              value={values[f.key] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              className={`${inputClass} mt-1.5`}
            />
            {f.hint && <p className="mt-1 text-[13px] text-muted">{f.hint}</p>}
          </div>
        );
      })}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button className={`${buttonClass.small}`} disabled={pending}>
          Save changes
        </button>
        <button type="button" className={buttonClass.quiet} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

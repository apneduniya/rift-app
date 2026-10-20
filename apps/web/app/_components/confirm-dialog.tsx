"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { buttonClass } from "./ui";

/**
 * A confirm before something that can't be taken back (prototype `ask()`): a trigger button,
 * then a native modal alert dialog with Cancel and the action. The action is a form posting to
 * a Server Action, so the server re-checks everything as usual. `typeToConfirm` asks the person
 * to type a word first (for the biggest steps). Replaces `window.confirm`.
 */
export function ConfirmDialog({
  trigger,
  triggerClassName = buttonClass.small,
  title,
  children,
  confirmLabel,
  cancelLabel = "Cancel",
  danger = false,
  action,
  fields = {},
  typeToConfirm,
}: {
  trigger: ReactNode;
  triggerClassName?: string;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  action: (formData: FormData) => void | Promise<void>;
  fields?: Record<string, string>;
  typeToConfirm?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const uid = useId();
  const [typed, setTyped] = useState("");
  const ready = !typeToConfirm || typed.trim().toUpperCase() === typeToConfirm.toUpperCase();
  return (
    <>
      <button
        type="button"
        className={triggerClassName}
        aria-haspopup="dialog"
        onClick={() => ref.current?.showModal()}
      >
        {trigger}
      </button>
      <dialog
        ref={ref}
        role="alertdialog"
        aria-labelledby={`${uid}-title`}
        aria-describedby={`${uid}-body`}
        className="otie-dialog"
        onClose={() => setTyped("")}
      >
        <h2 id={`${uid}-title`} className="text-[19px] font-semibold">
          {title}
        </h2>
        <div id={`${uid}-body`} className="mt-2 space-y-2 text-ink-2">
          {children}
        </div>
        <form action={action} className="mt-5">
          {Object.entries(fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {typeToConfirm ? (
            <label className="mb-4 block text-[14px] font-semibold text-ink-2">
              Type {typeToConfirm} to confirm
              <input
                className="mt-1.5 block min-h-12 w-full rounded-control border border-line bg-white px-3.5 text-base"
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </label>
          ) : null}
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              className={buttonClass.small}
              autoFocus
              onClick={() => ref.current?.close()}
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={!ready}
              className={danger ? buttonClass.smallDanger : buttonClass.smallDark}
            >
              {confirmLabel}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

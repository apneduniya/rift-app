"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";

/**
 * A drawer (prototype `.drawer`): a side sheet on desktop, a bottom sheet on phones. It is URL
 * state on an existing page (`?item=`, `?member=`, `?edit=`; integration doc §2.1), so the server
 * renders it only when the search param is there, a link can open it, and Back closes it.
 *
 * Native modal <dialog>: focus stays inside, Escape closes, and closing replaces the URL with
 * `closeHref` (the page without the param). Focus returns to the page title.
 */
export function Drawer({
  title,
  eyebrow,
  sub,
  closeHref,
  children,
  footer,
}: {
  title: string;
  eyebrow?: string;
  sub?: string;
  closeHref: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const close = () => {
    ref.current?.close();
  };
  return (
    <dialog
      ref={ref}
      className="otie-drawer"
      aria-labelledby="drawer-title"
      onClose={(e) => {
        // A dialog inside the drawer (a confirm) closing must not close the drawer too.
        if (e.target !== e.currentTarget) return;
        router.replace(closeHref, { scroll: false });
        document.getElementById("page-title")?.focus({ preventScroll: true });
      }}
    >
      <div className="flex min-h-full flex-col">
        <header className="flex items-start gap-3 border-b border-hairline px-6 pt-6 pb-5">
          <div className="min-w-0 flex-1">
            {eyebrow ? (
              <p className="mb-2 text-[13px] font-semibold text-muted">{eyebrow}</p>
            ) : null}
            <h2 id="drawer-title" className="font-serif text-[34px] leading-none font-normal">
              {title}
            </h2>
            {sub ? <p className="mt-2 text-ink-2">{sub}</p> : null}
          </div>
          <button type="button" className="otie-icon-b" aria-label="Close" onClick={close}>
            <X aria-hidden className="size-5" strokeWidth={1.8} />
          </button>
        </header>
        <div className="flex-1 px-6 py-5">{children}</div>
        {footer ? (
          <footer className="sticky bottom-0 flex flex-wrap items-center gap-2.5 border-t border-hairline bg-canvas px-6 pt-4 pb-[max(16px,env(safe-area-inset-bottom))]">
            {footer}
          </footer>
        ) : null}
      </div>
    </dialog>
  );
}

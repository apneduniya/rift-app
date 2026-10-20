"use client";

import { Ellipsis, Menu, X } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";
import { type NavEntry, NavIcon, type ShellKey } from "./nav";

/**
 * The phone menu: every page, in a native modal <dialog> (focus stays inside, Escape closes,
 * focus goes back to the button). A link closes it as the page changes.
 */
export function ShellMenu({
  entries,
  current,
  variant = "bar",
}: {
  entries: NavEntry[];
  current: ShellKey;
  variant?: "bar" | "tab";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className={variant === "tab" ? "otie-tab-more" : "otie-icon-b"}
        aria-label={variant === "tab" ? "More pages" : "Open the menu"}
        aria-haspopup="dialog"
        onClick={() => ref.current?.showModal()}
      >
        {variant === "tab" ? (
          <>
            <Ellipsis aria-hidden className="size-5" strokeWidth={1.8} />
            More
          </>
        ) : (
          <Menu aria-hidden className="size-5" strokeWidth={1.8} />
        )}
      </button>
      <dialog ref={ref} className="otie-drawer otie-menu" aria-label="Pages">
        <div className="flex items-center justify-between px-4 pt-4">
          <p className="text-[13px] font-semibold text-muted">Pages</p>
          <button
            type="button"
            className="otie-icon-b"
            aria-label="Close the menu"
            onClick={() => ref.current?.close()}
          >
            <X aria-hidden className="size-5" strokeWidth={1.8} />
          </button>
        </div>
        <nav aria-label="All pages" className="otie-nav px-3 pb-6">
          {entries.map((e) =>
            "key" in e ? (
              <Link
                key={e.key}
                href={e.href}
                aria-current={e.key === current ? "page" : undefined}
                onClick={() => ref.current?.close()}
              >
                <NavIcon icon={e.icon} />
                <span className="lb">{e.label}</span>
                {e.count ? <span className="otie-count">{e.count}</span> : null}
              </Link>
            ) : (
              <p key={e.group} className="grp">
                {e.group}
              </p>
            ),
          )}
        </nav>
      </dialog>
    </>
  );
}

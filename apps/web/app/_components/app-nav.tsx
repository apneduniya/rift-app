import Link from "next/link";

/**
 * The signed-in pages after sign-up (MVP scope Part 6 C), as one row of tabs under the header;
 * scrolls sideways on a 360 px phone. `pending` is how many approvals wait for the person's yes.
 */
const PAGES = [
  { id: "home", href: "/home", label: "Home" },
  { id: "approvals", href: "/approvals", label: "Approvals" },
  { id: "connections", href: "/connections", label: "Connections" },
  { id: "automations", href: "/automations", label: "Automations" },
  { id: "settings", href: "/settings", label: "Settings" },
  { id: "family", href: "/family", label: "Family" },
  { id: "vault", href: "/vault", label: "Vault" },
] as const;

export type AppPage = (typeof PAGES)[number]["id"];

export function AppNav({ current, pending = 0 }: { current: AppPage; pending?: number }) {
  return (
    <nav aria-label="Otie" className="-mx-5 mb-6 overflow-x-auto px-5 [scrollbar-width:none]">
      <ul className="flex min-w-max gap-1.5">
        {PAGES.map((p) => {
          const active = p.id === current;
          return (
            <li key={p.id}>
              <Link
                href={p.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-[14px] font-medium transition-colors ${
                  active ? "bg-ink text-white" : "text-muted hover:bg-subtle hover:text-ink"
                }`}
              >
                {p.label}
                {p.id === "approvals" && pending > 0 && (
                  <span
                    className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-[12px] tabular-nums ${active ? "bg-white text-ink" : "bg-accent text-white"}`}
                  >
                    {pending}
                    <span className="sr-only"> waiting</span>
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

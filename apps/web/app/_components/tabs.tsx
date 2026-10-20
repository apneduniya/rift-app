import Link from "next/link";

/**
 * Tabs as links on the same page (`?tab=history`), so each tab has its own URL, works without
 * JavaScript and the server renders only the open one (prototype `.tabs`: Approvals Waiting and
 * History, Family Week's days on phones). The open tab is `aria-current="page"`.
 */
export function TabLinks({
  label,
  tabs,
  current,
}: {
  label: string;
  tabs: Array<{ id: string; href: string; label: string; count?: number }>;
  current: string;
}) {
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto [scrollbar-width:none]">
      {tabs.map((t) => {
        const on = t.id === current;
        return (
          <Link
            key={t.id}
            href={t.href}
            scroll={false}
            aria-current={on ? "page" : undefined}
            className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[12px] px-3.5 text-[15px] font-semibold transition-colors ${
              on ? "bg-white text-ink shadow-card" : "text-ink-2 hover:text-ink"
            }`}
          >
            {t.label}
            {t.count !== undefined ? (
              <span className="rounded-full bg-mist px-2 text-[12px] tabular-nums">{t.count}</span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

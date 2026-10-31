import { Bell } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import type { ShellData } from "@/lib/shell";
import { isItem, type NavItem, NavIcon, navEntries, type ShellKey } from "./nav";
import { ShellMenu } from "./shell-menu";
import { MemberAvatar } from "./ui";
import { TimeZoneSync } from "../start/_components/time-zone-sync";

/**
 * The signed-in app shell of the approved UI (docs/design/otie-ui-integration.md §8.4): a
 * sidebar from 1100 px (groups: Home and Approvals · Live pages · Family), an icon rail from
 * 760 px, and on phones a top bar (menu, wordmark, approvals) with a tab bar at the bottom.
 * Server-rendered from `loadShell`; the only client part is the phone menu. It links to pages,
 * never decides access: each page runs its own checks.
 *
 * Pages move onto the shell one work package at a time; until then they keep `AppNav`.
 */
function Count({ n }: { n: number }) {
  return (
    <span className="otie-count">
      {n}
      <span className="sr-only"> waiting</span>
    </span>
  );
}

export function AppShell({
  shell,
  current,
  children,
}: {
  shell: ShellData;
  current: ShellKey;
  children: ReactNode;
}) {
  const entries = navEntries(shell);
  const items = entries.filter(isItem);
  const school = items.find((i) => i.icon === "school");
  const tabs: NavItem[] = [
    items[0] as NavItem,
    ...items.filter((i) => i.key === "week"),
    ...(school ? [school] : []),
    ...items.filter((i) => i.key === "approvals"),
  ];
  return (
    <div className="otie-app">
      <TimeZoneSync />
      <a className="otie-skip" href="#main">
        Skip to content
      </a>
      <aside className="otie-side" aria-label="Otie">
        <Link href="/home" className="otie-brand" aria-label="Otie, home">
          <Image src="/brand/otie-wordmark.svg" alt="" width={79} height={30} priority />
        </Link>
        <nav aria-label="Pages" className="otie-nav">
          {entries.map((e) =>
            isItem(e) ? (
              <Link
                key={e.key}
                href={e.href}
                aria-current={e.key === current ? "page" : undefined}
                aria-label={e.label}
              >
                <NavIcon icon={e.icon} />
                <span className="lb">{e.label}</span>
                <span aria-hidden className="lb-short">
                  {e.short}
                </span>
                {e.count ? <Count n={e.count} /> : null}
              </Link>
            ) : (
              <p key={e.group} className="grp">
                {e.group}
              </p>
            ),
          )}
        </nav>
        <div className="otie-me">
          <MemberAvatar name={shell.name} colour={shell.colour} />
          <span className="who">
            <b>{shell.name}</b>
            <span>{[shell.roleLabel, shell.family].filter(Boolean).join(" · ")}</span>
          </span>
          <form action="/api/auth/signout" method="post">
            <button className="otie-signout">Sign out</button>
          </form>
        </div>
      </aside>

      <header className="otie-topbar">
        <ShellMenu entries={entries} current={current} />
        <Link href="/home" className="otie-brand" aria-label="Otie, home">
          <Image src="/brand/otie-wordmark.svg" alt="" width={66} height={25} priority />
        </Link>
        <Link
          href="/approvals"
          className="otie-icon-b"
          aria-label={shell.pending ? `Approvals, ${shell.pending} waiting` : "Approvals"}
        >
          <Bell aria-hidden className="size-5" strokeWidth={1.8} />
          {shell.pending ? (
            <span aria-hidden className="otie-badge">
              {shell.pending}
            </span>
          ) : null}
        </Link>
      </header>

      <main id="main" tabIndex={-1} className="otie-main">
        <span aria-hidden className="otie-rule-l otie-rule-y" />
        <span aria-hidden className="otie-rule-r otie-rule-y" />
        {children}
      </main>

      <nav aria-label="Pages, short" className="otie-tabbar" data-tabs={tabs.length + 1}>
        {tabs.map((t) => (
          <Link key={t.key} href={t.href} aria-current={t.key === current ? "page" : undefined}>
            <NavIcon icon={t.icon} />
            <span className="lb">{t.short}</span>
            {t.count ? <Count n={t.count} /> : null}
          </Link>
        ))}
        <ShellMenu entries={entries} current={current} variant="tab" />
      </nav>
    </div>
  );
}

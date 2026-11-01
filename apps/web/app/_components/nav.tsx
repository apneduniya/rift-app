import {
  BookOpen,
  CalendarDays,
  CircleCheck,
  House,
  Link2,
  ListChecks,
  Lock,
  Luggage,
  Repeat,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import type { ShellData } from "@/lib/shell";

/** The shell's pages (shared by the server shell and the client phone menu). */
export type ShellKey =
  | "home"
  | "approvals"
  | "tasks"
  | "week"
  | `school:${string}`
  | `trip:${string}`
  | "family"
  | "connections"
  | "vault"
  | "automations"
  | "settings";

export interface NavItem {
  key: ShellKey;
  href: string;
  label: string;
  short: string;
  icon:
    | "home"
    | "approvals"
    | "tasks"
    | "week"
    | "school"
    | "trip"
    | "family"
    | "link"
    | "lock"
    | "auto"
    | "settings";
  count?: number;
}
export type NavEntry = NavItem | { group: string };

export const isItem = (e: NavEntry): e is NavItem => "key" in e;

const ICONS = {
  home: House,
  approvals: CircleCheck,
  tasks: ListChecks,
  week: CalendarDays,
  school: BookOpen,
  trip: Luggage,
  family: Users,
  link: Link2,
  lock: Lock,
  auto: Repeat,
  settings: SlidersHorizontal,
} as const;

export function NavIcon({ icon }: { icon: NavItem["icon"] }) {
  const Icon = ICONS[icon];
  return <Icon aria-hidden className="size-5 shrink-0" strokeWidth={1.8} />;
}

/** Today's pages, in the prototype's groups. Access is unchanged (D7 is open). */
export function navEntries(s: ShellData): NavEntry[] {
  return [
    { key: "home", href: "/home", label: "Home", short: "Home", icon: "home" },
    {
      key: "approvals",
      href: "/approvals",
      label: "Approvals",
      short: "Approvals",
      icon: "approvals",
      count: s.pending,
    },
    { key: "tasks", href: "/tasks", label: "Tasks", short: "Tasks", icon: "tasks" },
    { group: "Live pages" },
    { key: "week", href: "/p/week", label: "Family Week", short: "Week", icon: "week" },
    ...s.schools.map((c): NavItem => ({
      key: `school:${c.key}`,
      href: `/p/school/${c.key}`,
      label: c.me ? "My school" : `School · ${c.name}`,
      short: c.me ? "School" : c.name,
      icon: "school",
    })),
    // One per trip that isn't over yet (ADR-0029, S3), like the prototype's "Penang trip".
    ...s.trips.map((t): NavItem => ({
      key: `trip:${t.id}`,
      href: `/p/trip/${t.id}`,
      label: t.label,
      short: t.short,
      icon: "trip",
    })),
    { group: "Family" },
    { key: "family", href: "/family", label: "Family and access", short: "Family", icon: "family" },
    {
      key: "connections",
      href: "/connections",
      label: "Connections",
      short: "Links",
      icon: "link",
    },
    { key: "vault", href: "/vault", label: "Vault", short: "Vault", icon: "lock" },
    { key: "automations", href: "/automations", label: "Automations", short: "Auto", icon: "auto" },
    { key: "settings", href: "/settings", label: "Settings", short: "Settings", icon: "settings" },
  ];
}

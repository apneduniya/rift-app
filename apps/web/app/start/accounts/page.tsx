import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { userTimeZone } from "@/lib/activity";
import { APP_CATALOG, CONNECTABLE_TOOLKITS, googleRow } from "@/lib/apps";
import { type Connection, listConnections } from "@/lib/connections";
import { connector } from "@/lib/connector";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { syncAppStatuses } from "@/lib/onboarding";
import { loadOwnWhatsApp, ownWhatsAppShown } from "@/lib/own-whatsapp";
import { stepNumber } from "@/lib/steps";
import { Drawer } from "../../_components/drawer";
import { FilmHead, StartFrame } from "../../_components/onboarding";
import { actionsClass, buttonClass, LogoTile, Notice } from "../../_components/ui";
import { GroupPicker, GroupPickerFooter, OwnWhatsApp } from "../../connections/own-whatsapp";
import { finishAccounts } from "../actions";
import { SignUpCard } from "../_components/start-card";
import { AccountRow } from "./account-row";

export const metadata: Metadata = { title: "Connect your mail and calendars" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/** Outlook's row; Google's comes from what is connected already (`googleRow`). */
const OUTLOOK = {
  app: "outlook",
  logos: ["outlook"],
  label: "Outlook mail and calendar",
  provider: "Microsoft",
} as const;

const BASE = "/start/accounts";

/**
 * Flow A step 3 (rows O2 and O3, prototype `index.html?step=2`): the mail and calendar accounts
 * Otie reads and writes, through Composio (ADR-0019), using the Connections data: one row per
 * address with its apps, status and what the family sees. At least one to continue.
 *
 * O3, parents only (ADR-0030): "Your WhatsApp", the same linked-WhatsApp flow as Connections
 * (whose phone, QR or code, then pick groups in `?groups=<phone id>`). Optional: Continue never
 * waits for it. No consent screen (Adarsh, 2026-10-22).
 */
export default function AccountsPage({ searchParams }: PageProps<"/start/accounts">) {
  return <Accounts searchParams={searchParams} />;
}

async function Accounts({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = await requireStep("accounts");
  // Show Composio's current view (connected / needs reconnecting); best effort.
  let connections: Connection[] = [];
  try {
    await syncAppStatuses(
      db(),
      p.userId,
      await connector().statuses(p.userId),
      CONNECTABLE_TOOLKITS,
    );
    connections = await listConnections(db(), connector(), p.userId);
  } catch {
    // Composio unreachable: show what we last knew.
  }
  const parent = p.role === "admin" || p.role === "co_admin";
  const [sp, own, timeZone] = await Promise.all([
    searchParams,
    parent ? loadOwnWhatsApp(db(), p.userId) : null,
    userTimeZone(db(), p.userId),
  ]);
  // Parents only, and only while linking is on (or something is still linked to unlink).
  const ownShown = own?.canLink ? ownWhatsAppShown(own) : null;
  const pickFor =
    typeof sp["groups"] === "string" && ownShown
      ? (ownShown.phones.find((ph) => ph.id === sp["groups"]) ?? null)
      : null;
  const failedApp = APP_CATALOG.find((a) => a.id === sp["app"])?.name ?? "That account";
  const notice =
    sp["error"] === "permissions"
      ? `${failedApp} connected without the permission Otie needs. Connect again and leave every box ticked on the sign-in screen.`
      : sp["error"] === "cancelled"
        ? `${failedApp} didn't connect. Try again.`
        : sp["error"] === "unavailable"
          ? `We couldn't reach ${failedApp} right now. Try again in a few minutes.`
          : sp["error"] === "none"
            ? "Connect at least one mail or calendar account to continue."
            : null;
  const anyConnected = connections.some((c) => c.status === "ok");
  const ok = (toolkit: string) =>
    connections.some((c) => c.apps.some((a) => a.toolkit === toolkit && a.status === "ok"));
  const add = [
    { ...googleRow({ gmail: ok("gmail"), calendar: ok("googlecalendar") }), provider: "Google" },
    OUTLOOK,
  ];

  return (
    <StartFrame
      step={stepNumber(p.role, "accounts")}
      exit
      pose="mail"
      line={
        anyConnected
          ? "Got it. I'll keep the family's week up to date from these."
          : "Your mail and calendars are where the school dates hide."
      }
      card={<SignUpCard p={p} />}
    >
      <FilmHead
        title="Connect your mail and calendars"
        sub="Otie reads and writes. It asks before it sends mail outside the family, invites people or books."
      />
      {notice && <Notice className="mt-6">{notice}</Notice>}
      {connections.length > 0 && (
        <ul className="otie-in mt-8 grid grid-cols-1 gap-3">
          {connections.map((c) => (
            <AccountRow
              key={c.account}
              account={c.account}
              apps={c.apps.map((a) => a.name).join(" · ")}
              status={c.status}
              sharing={c.sharing}
              reconnect={
                APP_CATALOG.find(
                  (x) => x.toolkit === c.apps.find((a) => a.status !== "ok")?.toolkit,
                )?.id ?? null
              }
            />
          ))}
        </ul>
      )}
      <h2 className="mt-8 text-[15px] font-semibold text-ink-2">
        {connections.length > 0 ? "Add another account" : "Add an account"}
      </h2>
      <ul className="otie-in mt-3 grid grid-cols-1 gap-3">
        {add.map((a) => {
          return (
            <li
              key={a.app}
              className="flex min-h-[68px] items-center gap-3.5 rounded-option border border-line bg-white px-4"
            >
              <LogoTile>
                {a.logos.map((id) => {
                  const logo = APP_CATALOG.find((x) => x.id === id)?.logo;
                  const size = a.logos.length > 1 ? 16 : 24;
                  return logo && <Image key={id} src={logo} alt="" width={size} height={size} />;
                })}
              </LogoTile>
              <div className="min-w-0 flex-1">
                <p className="text-[16px] leading-snug font-semibold">{a.label}</p>
                <p className="text-[14px] text-muted">{a.provider}</p>
              </div>
              <a
                href={`/api/apps/connect?app=${a.app}${connections.length > 0 ? "&another=1" : ""}`}
                className={buttonClass.small}
                aria-label={`Add ${a.label}`}
              >
                Add
              </a>
            </li>
          );
        })}
      </ul>

      {ownShown ? (
        <section aria-labelledby="own-wa" className="mt-8">
          <h2 id="own-wa" className="text-[15px] font-semibold text-ink-2">
            Your WhatsApp groups <span className="font-normal text-muted">(optional)</span>
          </h2>
          <p className="mt-1 text-[14px] text-muted">
            Class, swim, tuition and family groups. Skip it if you like: you can link a phone any
            time in Connections.
          </p>
          <div className="mt-3 rounded-option border border-line bg-white p-4">
            <OwnWhatsApp initial={ownShown} timeZone={timeZone} base={BASE} />
          </div>
        </section>
      ) : null}

      <p className="mt-5 flex items-start gap-2 text-[14px] leading-relaxed text-muted">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        You sign in on each provider&rsquo;s own page. Otie never sees your password.
      </p>
      <form action={finishAccounts} className="flex flex-1 flex-col">
        <div className={actionsClass}>
          <button className={buttonClass.primary} disabled={!anyConnected}>
            Continue
          </button>
          {!anyConnected && (
            <p className="mt-2 text-center text-[13px] text-muted">
              Connect at least one to continue.
            </p>
          )}
        </div>
      </form>

      {typeof sp["groups"] === "string" && ownShown ? (
        pickFor?.status === "linked" && ownShown.enabled && ownShown.canLink ? (
          <Drawer
            eyebrow={`WhatsApp · ${pickFor.title}`}
            title="Groups Otie may read"
            sub="Otie reads only these. It never posts in them."
            closeHref={BASE}
            footer={<GroupPickerFooter base={BASE} />}
          >
            <GroupPicker phoneId={pickFor.id} initial={pickFor.chats} base={BASE} />
          </Drawer>
        ) : (
          <Drawer eyebrow="WhatsApp" title="Groups Otie may read" closeHref={BASE}>
            <p className="text-ink-2">
              {!ownShown.enabled
                ? "Reading linked WhatsApp is paused for now, so groups can't be picked."
                : "Link that phone first, then pick the groups Otie may read."}
            </p>
          </Drawer>
        )
      ) : null}
    </StartFrame>
  );
}

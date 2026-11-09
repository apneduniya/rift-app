import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { listConnections, storedItemCount } from "@/lib/connections";
import { connector } from "@/lib/connector";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { loadShell } from "@/lib/shell";
import { AppShell } from "../../_components/app-shell";
import { buttonClass } from "../../_components/ui";
import { removeAccount } from "../actions";

export const metadata: Metadata = { title: "Remove an account" };

/**
 * No page-wide skeleton: it reads the session, so it blocks on the server and a tap keeps the
 * current page (and the tab bar) up until this one is ready. The skeleton showed for React's
 * ~300 ms minimum, without the header or tab bar, and then the page jumped in under it.
 */
export const instant = false;

/**
 * Flow E7 step 2: one confirm screen that says exactly what happens, including how many Family
 * Week items read from the account are deleted with it (the only copy Otie keeps, ADR-0022). A page
 * styled like the prototype's dialog (integration doc §2.1: pages stay pages). Deletion is
 * immediate, so the copy says "now", not the prototype's "within 24 hours" (§6 #6, §6.1).
 */
export default function RemovePage({ searchParams }: PageProps<"/connections/remove">) {
  return <Remove searchParams={searchParams} />;
}

async function Remove({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = await requireMember();
  const raw = (await searchParams)["account"];
  const wanted = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const connection = (await listConnections(db(), connector(), p.userId)).find(
    (c) => c.account.toLowerCase() === wanted,
  );
  if (!connection) redirect("/connections");
  const apps = connection.apps.map((a) => a.name).join(", ");
  const [stored, shell] = await Promise.all([
    storedItemCount(db(), p.userId, connection.account),
    loadShell(db(), p, new Date()),
  ]);
  return (
    <AppShell shell={shell} current="connections">
      <div className="flex min-h-[70vh] items-start justify-center px-0 pt-10 md:items-center md:pt-0">
        <section
          aria-labelledby="page-title"
          className="otie-in w-full max-w-[520px] rounded-card border border-line bg-white p-6 shadow-float md:p-7"
        >
          <h1
            id="page-title"
            tabIndex={-1}
            className="text-[22px] leading-snug font-semibold text-balance"
          >
            Remove <span className="break-all">{connection.account}</span>?
          </h1>
          <div className="mt-3 space-y-2.5 text-ink-2">
            <p>
              Otie stops reading {apps} from this account now, and the connection is deleted.{" "}
              {stored > 0
                ? `Otie also deletes the ${stored} ${stored === 1 ? "item" : "items"} it saved from it for your family's pages.`
                : "Otie doesn’t keep a copy of your mail or calendar, so nothing else is left to delete."}
            </p>
            <ul className="list-disc space-y-1 pl-5">
              <li>Items you already shared stay on the family calendar until you remove them.</li>
              <li>Otie confirms in your WhatsApp chat.</li>
              <li>You can connect it again any time.</li>
            </ul>
          </div>
          <form action={removeAccount} className="mt-6 flex flex-wrap justify-end gap-2.5">
            <input type="hidden" name="account" value={connection.account} />
            <Link href="/connections" className={`${buttonClass.small} min-h-11 px-4`}>
              Cancel
            </Link>
            <button className={buttonClass.smallDanger}>Remove and delete</button>
          </form>
        </section>
      </div>
    </AppShell>
  );
}

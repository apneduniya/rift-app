import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { listConnections, storedItemCount } from "@/lib/connections";
import { connector } from "@/lib/connector";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { buttonClass, Lead, Loading, Screen, Title } from "../../_components/ui";
import { SignOut } from "../../start/_components/signout";
import { removeAccount } from "../actions";

export const metadata: Metadata = { title: "Remove an account" };

/**
 * Flow E7 step 2: one confirm screen that says exactly what happens, including how many Family
 * Week items read from the account are deleted with it (the only copy Otie keeps, ADR-0022).
 */
export default function RemovePage({ searchParams }: PageProps<"/connections/remove">) {
  return (
    <Suspense fallback={<Loading />}>
      <Remove searchParams={searchParams} />
    </Suspense>
  );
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
  const stored = await storedItemCount(db(), p.userId, connection.account);
  return (
    <Screen
      header={<SignOut />}
      actions={
        <form action={removeAccount} className="space-y-2.5">
          <input type="hidden" name="account" value={connection.account} />
          <button className={buttonClass.danger}>Remove and delete</button>
          <Link href="/connections" className={buttonClass.secondary}>
            Cancel
          </Link>
        </form>
      }
    >
      <Title>
        Remove <span className="break-all">{connection.account}</span>?
      </Title>
      <Lead>
        Otie stops reading {apps} from this account now, and the connection is deleted.{" "}
        {stored > 0
          ? `Otie also deletes the ${stored} ${stored === 1 ? "item" : "items"} it read from it for Family Week.`
          : "Otie doesn’t keep a copy of your mail or calendar, so nothing else is left to delete."}
      </Lead>
      <ul className="mt-6 space-y-2 text-[15px] leading-relaxed text-ink">
        <li>Items you already shared stay on the family calendar until you remove them.</li>
        <li>Otie confirms in your WhatsApp chat.</li>
        <li>You can connect it again any time.</li>
      </ul>
    </Screen>
  );
}

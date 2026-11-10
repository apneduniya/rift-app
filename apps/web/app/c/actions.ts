"use server";

import { redirect } from "next/navigation";
import { readConnectLink, someoneElse, startChatConnect } from "@/lib/chat-connect";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";

/**
 * Continue on a chat link's confirm page (OT-011). A Server Action: a same-origin POST (Next.js
 * compares Origin with Host), so a link preview, a prefetch or another site can't start it. It
 * checks the signed link again (bound with `.bind(null, token)` by the page) and refuses someone
 * signed in to the portal as another person.
 */
export async function continueConnect(token: unknown): Promise<void> {
  const link = typeof token === "string" ? readConnectLink(token) : null;
  if (!link?.ok) redirect(`/connected?state=${link?.reason ?? "expired"}`);
  if (someoneElse(link.claims, await currentUserId())) redirect("/connected?state=not-yours");
  redirect(await startChatConnect(db(), link, token as string));
}

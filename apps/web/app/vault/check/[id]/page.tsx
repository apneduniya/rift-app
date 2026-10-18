import { Smartphone } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { returnPage } from "@/lib/names";
import { loadCheck } from "@/lib/vault";
import {
  buttonClass,
  inputClass,
  labelClass,
  Lead,
  Loading,
  Notice,
  Screen,
  Title,
} from "../../../_components/ui";
import { AutoRefresh } from "./auto-refresh";

export const metadata: Metadata = { title: "Login check", robots: { index: false, follow: false } };

/**
 * A login check (Flow E1): a school portal asked for Singpass or a one-time code while Otie was
 * reading it. Only the parent who saved the login (the database checks) sees this. Singpass: they
 * approve in the Singpass app and the read carries on by itself. A code: they type it here, and it
 * goes straight to the vault service, which hands it to that read once.
 */
export default function CheckPage({ params, searchParams }: PageProps<"/vault/check/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Check params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Check({
  params,
  searchParams,
}: {
  params: PageProps<"/vault/check/[id]">["params"];
  searchParams: PageProps<"/vault/check/[id]">["searchParams"];
}) {
  const { id } = await params;
  const q = await searchParams;
  const userId = await currentUserId();
  if (!userId) {
    const next = returnPage(`vault-check-${id}`);
    redirect(next ? `/signin?next=${next}` : "/signin");
  }
  const page = /^[0-9a-f-]{36}$/.test(id)
    ? await loadCheck(db(), userId, id)
    : { kind: "missing" as const };
  if (page.kind === "missing")
    return (
      <Screen>
        <Title>This login check isn&rsquo;t yours</Title>
        <Lead>Only the parent who saved the login can do it, signed in as themselves.</Lead>
      </Screen>
    );
  const { check, codeForm } = page;
  const child = check.memberName.trim().split(/\s+/)[0] || check.memberName;
  if (check.state !== "waiting")
    return (
      <Screen>
        <Title>{check.state === "done" ? "Done, thank you" : "This check has run out"}</Title>
        <Lead>
          {check.state === "done"
            ? `Otie carried on reading ${child}'s ${check.label}.`
            : `Ask Otie again in your chat when you're ready, and it will try ${child}'s ${check.label} once more.`}
        </Lead>
      </Screen>
    );
  return (
    <Screen>
      <AutoRefresh />
      <span
        aria-hidden
        className="mb-6 flex size-12 items-center justify-center rounded-full bg-subtle"
      >
        <Smartphone className="size-5 text-muted" />
      </span>
      <Title>
        {check.label} wants a login check for {child}
      </Title>
      {check.kind === "singpass" ? (
        <Lead>
          Open the Singpass app on your phone and approve the request. Otie carries on by itself;
          this page updates when it&rsquo;s done.
        </Lead>
      ) : check.kind === "code" ? (
        <>
          <Lead>Type the code the school sent to your phone. It goes to this read only, once.</Lead>
          {q["sent"] === "1" && (
            <Notice tone="info" className="mt-6">
              Sent. Otie is typing it in now.
            </Notice>
          )}
          {q["error"] === "code" && (
            <Notice className="mt-6" role="alert">
              That doesn&rsquo;t look like a code. Type just the digits.
            </Notice>
          )}
          {codeForm ? (
            // Posts to the vault service, not to this portal.
            <form
              method="post"
              action={codeForm.action}
              className="mt-6 space-y-4"
              autoComplete="off"
            >
              <input type="hidden" name="token" value={codeForm.token} />
              <label className={labelClass}>
                Code
                <input
                  name="code"
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={12}
                  className={`${inputClass} mt-2`}
                />
              </label>
              <button className={buttonClass.primary}>Send code</button>
            </form>
          ) : (
            <Notice className="mt-6">Typing codes isn&rsquo;t set up on this server.</Notice>
          )}
        </>
      ) : (
        <Lead>
          The portal asked for a puzzle Otie can&rsquo;t do. Sign in on the portal yourself.
        </Lead>
      )}
      <p className="mt-6 text-[14px] text-muted">
        Until then the School page keeps {child}&rsquo;s last data.
      </p>
    </Screen>
  );
}

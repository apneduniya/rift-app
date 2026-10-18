import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireProgress } from "@/lib/dal";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import { addLoginForm, platformsFor, returnPathOf } from "@/lib/vault";
import {
  actionsClass,
  buttonClass,
  Group,
  inputClass,
  labelClass,
  Lead,
  Loading,
  Notice,
  Screen,
  Title,
} from "../../_components/ui";

export const metadata: Metadata = { title: "Add a school login" };

/**
 * Add (or replace) one login (ADR-0017, ADR-0025): pick the person and the portal here, then type
 * the username and password into a form that posts straight to the vault service with a token
 * this page signed. The portal's servers never receive the password, and the AI never sees it.
 * Reached from the Vault page, the /start/school sign-up step, and the link Otie sends in chat.
 */
export default function AddLoginPage({ searchParams }: PageProps<"/vault/add">) {
  return (
    <Suspense fallback={<Loading />}>
      <AddLogin searchParams={searchParams} />
    </Suspense>
  );
}

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

async function AddLogin({
  searchParams,
}: {
  searchParams: PageProps<"/vault/add">["searchParams"];
}) {
  const p = await requireProgress();
  const q = await searchParams;
  const returnTo = returnPathOf(str(q["return"]));
  const back = returnTo === "/start/school" ? "/start/school" : "/vault";
  const family = await getFamily(db(), p.userId);
  const parent = family?.myRole === "admin" || family?.myRole === "co_admin";
  if (!family || !parent)
    return (
      <Screen>
        <Title>Only a parent can add school logins</Title>
        <Lead>Ask a parent to add it in the Vault.</Lead>
      </Screen>
    );
  const memberId = str(q["member"]);
  const member = family.members.find((m) => m.id === memberId);
  const keep = (extra: Record<string, string>) =>
    `/vault/add?${new URLSearchParams({ ...(memberId ? { member: memberId } : {}), return: returnTo, ...extra }).toString()}`;

  if (!member)
    return (
      <Screen>
        <Title>Whose login?</Title>
        <Group as="ul" className="mt-6">
          {family.members
            .filter((m) => m.role === "child" || m.role === "child_profile" || m.isMe)
            .map((m) => (
              <li key={m.id}>
                <Link
                  className="block p-4 font-medium hover:bg-subtle"
                  href={`/vault/add?${new URLSearchParams({ member: m.id, return: returnTo }).toString()}`}
                >
                  {m.isMe ? "Mine (Parents Gateway)" : m.name}
                </Link>
              </li>
            ))}
        </Group>
      </Screen>
    );

  const platformId = str(q["platform"]);
  const platforms = platformsFor(member);
  if (!platformId || !platforms.some((x) => x.id === platformId))
    return (
      <Screen>
        <Title>
          {member.isMe ? "Which of your portals?" : `Which portal is ${member.name}'s?`}
        </Title>
        <Group as="ul" className="mt-6">
          {platforms.map((x) => (
            <li key={x.id}>
              <Link className="block p-4 hover:bg-subtle" href={keep({ platform: x.id })}>
                <span className="block font-medium">{x.name}</span>
                <span className="block text-[14px] text-muted">{x.covers}</span>
              </Link>
            </li>
          ))}
        </Group>
        <p className="mt-6">
          <Link href={back} className={buttonClass.quiet}>
            Back
          </Link>
        </p>
      </Screen>
    );

  const useBy = str(q["useBy"]) === "me" ? "me" : "parents";
  const address = str(q["address"]);
  if (platformId === "other" && !address)
    return (
      <Screen>
        <Title>Which website?</Title>
        <Lead>The login is saved for this exact address and used nowhere else.</Lead>
        <form method="get" action="/vault/add" className="mt-6 space-y-4">
          <input type="hidden" name="member" value={member.id} />
          <input type="hidden" name="platform" value="other" />
          <input type="hidden" name="return" value={returnTo} />
          <label className={labelClass}>
            Address
            <input
              name="address"
              required
              className={`${inputClass} mt-2`}
              placeholder="https://portal.school.example"
            />
          </label>
          <label className={labelClass}>
            Name (optional)
            <input name="label" maxLength={80} className={`${inputClass} mt-2`} />
          </label>
          <button className={buttonClass.primary}>Next</button>
        </form>
      </Screen>
    );

  const form = await addLoginForm(db(), p.userId, {
    memberId: member.id,
    platform: platformId,
    address,
    label: str(q["label"]),
    useBy,
    returnTo,
    replace: str(q["replace"]),
  });
  if (!form.ok)
    return (
      <Screen>
        <Title>
          {form.reason === "address" ? "That address won't work" : "Can't add this login"}
        </Title>
        <Lead>
          {form.reason === "off"
            ? "Saving logins isn't set up on this server yet."
            : form.reason === "address"
              ? "Use the portal's https:// address."
              : "Go back and pick again."}
        </Lead>
        <p className="mt-6">
          <Link href={back} className={buttonClass.quiet}>
            Back
          </Link>
        </p>
      </Screen>
    );

  const who = member.isMe ? "your" : `${member.name}'s`;
  return (
    <Screen>
      <Title>
        {form.replacing ? "Change" : "Add"} {who} {form.platform.name} login
      </Title>
      <Lead>
        Saved for {new URL(form.origin).hostname} only, encrypted. Otie signs in once now to check
        it works. After that it uses it only to read, never to submit or change anything, and asks
        you before it reads.
      </Lead>
      {/* Posts to the vault service, not to this portal: the password never reaches Otie's app. */}
      <form
        method="post"
        action={form.action}
        className="mt-6 flex flex-1 flex-col"
        autoComplete="off"
      >
        <input type="hidden" name="token" value={form.token} />
        {form.platform.noPassword ? (
          <Notice tone="info">
            Nothing to type: Parents Gateway signs in with your Singpass, so Otie asks you to
            approve on your phone each time.
          </Notice>
        ) : (
          <div className="space-y-4">
            <label className={labelClass}>
              Username
              <input
                name="username"
                required
                maxLength={200}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className={`${inputClass} mt-2`}
              />
            </label>
            <label className={labelClass}>
              Password
              <input
                name="password"
                type="password"
                required
                maxLength={200}
                autoComplete="new-password"
                className={`${inputClass} mt-2`}
              />
            </label>
          </div>
        )}
        <p className="mt-4 flex items-start gap-2 text-[14px] text-muted">
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          {useBy === "me"
            ? "Only you can have Otie use it."
            : "Both parents can have Otie use it."}{" "}
          <Link
            href={keep({
              platform: platformId,
              useBy: useBy === "me" ? "parents" : "me",
              ...(address ? { address } : {}),
              ...(str(q["label"]) ? { label: str(q["label"]) ?? "" } : {}),
              ...(str(q["replace"]) ? { replace: str(q["replace"]) ?? "" } : {}),
            })}
            className="underline underline-offset-4"
          >
            {useBy === "me" ? "Let both parents" : "Only me"}
          </Link>
        </p>
        <div className={actionsClass}>
          <button className={buttonClass.primary}>Save</button>
          <Link href={back} className={`${buttonClass.quiet} mt-2 w-full`}>
            Cancel
          </Link>
        </div>
      </form>
    </Screen>
  );
}

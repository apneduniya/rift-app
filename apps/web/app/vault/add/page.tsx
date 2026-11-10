import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { type ReactNode } from "react";
import { requireProgress } from "@/lib/dal";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import type { Progress } from "@/lib/onboarding";
import { loadShell } from "@/lib/shell";
import { currentStep } from "@/lib/steps";
import { addLoginForm, platformsFor, returnPathOf } from "@/lib/vault";
import { AppShell } from "../../_components/app-shell";
import { PageHead } from "../../_components/page-head";
import {
  actionsClass,
  buttonClass,
  Card,
  Group,
  inputClass,
  labelClass,
  Lead,
  Notice,
  Screen,
  Title,
} from "../../_components/ui";

export const metadata: Metadata = { title: "Add a school login" };

/**
 * No page-wide skeleton: it reads the session, so it blocks on the server and a tap keeps the
 * current page (and the tab bar) up until this one is ready. The skeleton showed for React's
 * ~300 ms minimum, without the header or tab bar, and then the page jumped in under it.
 */
export const instant = false;

/**
 * Add (or replace) one login (ADR-0017, ADR-0025): pick the person and the portal here, then type
 * the username and password into a form that posts straight to the vault service with a token
 * this page signed. The portal's servers never receive the password, and the AI never sees it.
 * Reached from the Vault page, the /start/school sign-up step, and the link Otie sends in chat.
 *
 * It stays a page (integration doc §2.1), styled like the prototype's drawer on the app shell for
 * someone who has finished sign-up (WP7); during sign-up it keeps the sign-up screen. The forms
 * that post to the vault service are unchanged (ADR-0025).
 */
export default function AddLoginPage({ searchParams }: PageProps<"/vault/add">) {
  return <AddLogin searchParams={searchParams} />;
}

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/**
 * One step of adding a login: on the app shell (a glass card under the page head) for a member
 * on the Vault, or the plain sign-up screen while signing up (`/start/school`).
 */
async function Frame({
  p,
  inSignUp,
  title,
  lead,
  children,
}: {
  p: Progress;
  inSignUp: boolean;
  title: string;
  lead?: string;
  children?: ReactNode;
}) {
  if (inSignUp || currentStep(p) !== "done")
    return (
      <Screen>
        <Title>{title}</Title>
        {lead ? <Lead>{lead}</Lead> : null}
        {children}
      </Screen>
    );
  const shell = await loadShell(db(), p, new Date());
  return (
    <AppShell shell={shell} current="vault">
      <PageHead eyebrow="Vault" title={title} sub={lead} pose="eyes" />
      <div className="otie-page">
        <Card glass className="otie-in mx-auto flex w-full max-w-[600px] flex-col">
          {children}
        </Card>
      </div>
    </AppShell>
  );
}

async function AddLogin({
  searchParams,
}: {
  searchParams: PageProps<"/vault/add">["searchParams"];
}) {
  const p = await requireProgress();
  const q = await searchParams;
  const returnTo = returnPathOf(str(q["return"]));
  const back = returnTo === "/start/school" ? "/start/school" : "/vault";
  const inSignUp = returnTo === "/start/school";
  const frame = { p, inSignUp };
  const onShell = !inSignUp && currentStep(p) === "done";
  const family = await getFamily(db(), p.userId);
  const parent = family?.myRole === "admin" || family?.myRole === "co_admin";
  if (!family || !parent)
    return (
      <Frame
        {...frame}
        title="Only a parent can add school logins"
        lead="Ask a parent to add it in the Vault."
      />
    );
  const memberId = str(q["member"]);
  const member = family.members.find((m) => m.id === memberId);
  const keep = (extra: Record<string, string>) =>
    `/vault/add?${new URLSearchParams({ ...(memberId ? { member: memberId } : {}), return: returnTo, ...extra }).toString()}`;

  if (!member)
    return (
      <Frame {...frame} title="Whose login?">
        <Group as="ul" className="mt-6 first:mt-0">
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
      </Frame>
    );

  const platformId = str(q["platform"]);
  const platforms = platformsFor(member);
  if (!platformId || !platforms.some((x) => x.id === platformId))
    return (
      <Frame
        {...frame}
        title={member.isMe ? "Which of your portals?" : `Which portal is ${member.name}'s?`}
      >
        <Group as="ul" className="mt-6 first:mt-0">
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
      </Frame>
    );

  const useBy = str(q["useBy"]) === "me" ? "me" : "parents";
  const address = str(q["address"]);
  if (platformId === "other" && !address)
    return (
      <Frame
        {...frame}
        title="Which website?"
        lead="The login is saved for this exact address and used nowhere else."
      >
        <form method="get" action="/vault/add" className="mt-6 space-y-4 first:mt-0">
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
      </Frame>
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
      <Frame
        {...frame}
        title={form.reason === "address" ? "That address won't work" : "Can't add this login"}
        lead={
          form.reason === "off"
            ? "Saving logins isn't set up on this server yet."
            : form.reason === "address"
              ? "Use the portal's https:// address."
              : "Go back and pick again."
        }
      >
        <p className="mt-6 first:mt-0">
          <Link href={back} className={buttonClass.quiet}>
            Back
          </Link>
        </p>
      </Frame>
    );

  const who = member.isMe ? "your" : `${member.name}'s`;
  return (
    <Frame
      {...frame}
      title={`${form.replacing ? "Change" : "Add"} ${who} ${form.platform.name} login`}
      lead={`Saved for ${new URL(form.origin).hostname} only, encrypted. Otie signs in once now to check it works. After that it uses it only to read, never to submit or change anything, and asks you before it reads.`}
    >
      {/* Posts to the vault service, not to this portal: the password never reaches Otie's app. */}
      <form
        method="post"
        action={form.action}
        className="mt-6 flex flex-1 flex-col first:mt-0"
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
            : "Every parent can have Otie use it."}{" "}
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
            {useBy === "me" ? "Let every parent" : "Only me"}
          </Link>
        </p>
        <div className={onShell ? "mt-6" : actionsClass}>
          <button className={buttonClass.primary}>Save</button>
          <Link href={back} className={`${buttonClass.quiet} mt-2 w-full`}>
            Cancel
          </Link>
        </div>
      </form>
    </Frame>
  );
}

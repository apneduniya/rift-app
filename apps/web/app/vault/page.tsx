import { KeyRound, Lock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { formatWhen } from "@/lib/when";
import { activityText, loadVault, vaultEnabled, verifyText } from "@/lib/vault";
import { userTimeZone } from "@/lib/activity";
import { AppNav } from "../_components/app-nav";
import {
  buttonClass,
  Group,
  Lead,
  Loading,
  MemberAvatar,
  Notice,
  Screen,
  StatusChip,
  Title,
} from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { changeUseBy, pauseAll, removeVaultLogin } from "./actions";

export const metadata: Metadata = { title: "Vault" };

/**
 * The family Vault (ADR-0017, ADR-0025): each child's school portal logins, who may have Otie use
 * them and what Otie may do (read only), "needs a login check", the activity log, and "Pause all".
 * Parents only. Passwords are typed only here, into a form that posts to the vault service; this
 * page never shows one, and the AI never sees one.
 */
export default function VaultPage({ searchParams }: PageProps<"/vault">) {
  return (
    <Suspense fallback={<Loading />}>
      <Vault searchParams={searchParams} />
    </Suspense>
  );
}

const ERRORS: Record<string, string> = {
  expired: "That form was open too long. Add the login again.",
  token_used: "That form was already used. Add the login again if it isn't listed.",
  missing: "Type both the username and the password.",
  not_allowed: "Only a parent can add logins.",
  duplicate: "That login is already saved.",
};

async function Vault({ searchParams }: { searchParams: PageProps<"/vault">["searchParams"] }) {
  const p = await requireMember();
  const q = await searchParams;
  const [page, timeZone] = await Promise.all([
    loadVault(db(), p.userId),
    userTimeZone(db(), p.userId),
  ]);
  const error = typeof q["error"] === "string" ? (ERRORS[q["error"]] ?? "That didn't work.") : null;
  return (
    <Screen header={<SignOut />}>
      <AppNav current="vault" />
      <Title>Vault</Title>
      {page.kind === "child" ? (
        <Lead>
          Your parents keep school logins here so Otie can read your school portals. Only they can
          see or change them.
        </Lead>
      ) : (
        <>
          <Lead>
            Your children&rsquo;s school logins. Otie uses them only to read, signs in by code, and
            the AI never sees a password.
          </Lead>
          {typeof q["saved"] === "string" && (
            <Notice tone="info" className="mt-6">
              Saved. Otie asks you before it uses a login for the first time.
            </Notice>
          )}
          {error && (
            <Notice className="mt-6" role="alert">
              {error}
            </Notice>
          )}
          {!vaultEnabled() && (
            <Notice tone="info" className="mt-6">
              Saving logins isn&rsquo;t set up on this server yet.
            </Notice>
          )}

          <form action={pauseAll} className="mt-6">
            <input type="hidden" name="paused" value={page.paused ? "0" : "1"} />
            <div className="flex items-center gap-3 rounded-2xl border border-line bg-white p-4">
              <Lock aria-hidden className="size-5 shrink-0 text-muted" />
              <p className="min-w-0 flex-1 text-[15px]">
                {page.paused
                  ? "Paused: Otie can't use any saved login."
                  : "Otie may use these logins when you say so."}
              </p>
              <button type="submit" className={buttonClass.small}>
                {page.paused ? "Resume" : "Pause all"}
              </button>
            </div>
          </form>

          {page.people.map(({ member, logins }) => (
            <section key={member.id} className="mt-8" aria-labelledby={`m-${member.id}`}>
              <div className="flex items-center gap-3">
                <MemberAvatar name={member.name} colour={member.colour} />
                <h2 id={`m-${member.id}`} className="flex-1 text-base font-medium">
                  {member.isMe ? "You" : member.name}
                </h2>
                {vaultEnabled() && (
                  <Link
                    href={`/vault/add?member=${member.id}`}
                    className={buttonClass.small}
                    aria-label={`Add a login for ${member.isMe ? "you" : member.name}`}
                  >
                    Add
                  </Link>
                )}
              </div>
              {logins.length > 0 && (
                <Group as="ul" className="mt-3">
                  {logins.map((l) => (
                    <li key={l.id} className="space-y-2 p-4">
                      <div className="flex items-start gap-3">
                        <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{l.label}</p>
                          <p className="text-[14px] text-muted">
                            {[
                              new URL(l.origin).hostname,
                              l.usernameHint,
                              l.useBy === "me" ? "only the parent who added it" : "both parents",
                              "read only",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                          {(() => {
                            const v = verifyText(l.verifyState);
                            return v ? (
                              <p
                                className={`text-[14px] ${v.tone === "warn" ? "text-warn" : v.tone === "ok" ? "text-ok" : "text-muted"}`}
                                data-testid="verify-state"
                              >
                                {v.text}
                              </p>
                            ) : null;
                          })()}
                          <p className="text-[14px] text-muted">
                            {l.lastReadOkAt
                              ? `Last read ${formatWhen(l.lastReadOkAt, timeZone)}`
                              : "Not read yet"}
                          </p>
                        </div>
                        {l.needsCheck && <StatusChip tone="warn">Needs a login check</StatusChip>}
                      </div>
                      {l.needsCheck && l.openCheckId && (
                        <Link
                          href={`/vault/check/${l.openCheckId}`}
                          className="text-[15px] font-medium underline underline-offset-4"
                        >
                          Do the login check
                        </Link>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {l.addedByMe && (
                          <form action={changeUseBy}>
                            <input type="hidden" name="id" value={l.id} />
                            <input
                              type="hidden"
                              name="useBy"
                              value={l.useBy === "me" ? "parents" : "me"}
                            />
                            <button type="submit" className={buttonClass.small}>
                              {l.useBy === "me" ? "Let both parents use it" : "Only me"}
                            </button>
                          </form>
                        )}
                        {vaultEnabled() && !PLATFORM_NO_PASSWORD.has(l.platform) && (
                          <Link
                            href={`/vault/add?member=${member.id}&platform=${l.platform}&replace=${l.id}`}
                            className={buttonClass.small}
                          >
                            Change password
                          </Link>
                        )}
                        <form action={removeVaultLogin}>
                          <input type="hidden" name="id" value={l.id} />
                          <button type="submit" className={buttonClass.small}>
                            Remove
                          </button>
                        </form>
                      </div>
                    </li>
                  ))}
                </Group>
              )}
            </section>
          ))}

          <section className="mt-10" aria-labelledby="activity">
            <h2
              id="activity"
              className="text-[13px] font-semibold tracking-wide text-muted uppercase"
            >
              Activity
            </h2>
            {page.activity.length === 0 ? (
              <p className="mt-2 text-[15px] text-muted">Nothing yet.</p>
            ) : (
              <ul className="mt-2 space-y-1.5 text-[15px]">
                {page.activity.map((a) => (
                  <li key={a.id}>
                    {activityText(a)}{" "}
                    <span className="text-muted">· {formatWhen(a.at, timeZone)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Screen>
  );
}

const PLATFORM_NO_PASSWORD = new Set(["parents_gateway"]);

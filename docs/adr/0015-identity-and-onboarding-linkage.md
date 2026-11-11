# ADR-0015: Prove identity by user-initiated messages and bind web steps with single-use codes

- **Status:** Accepted (Adarsh, 2026-10-12, go-ahead to build)
- **Date:** 2026-10-11
- **Deciders:** Adarsh
- **Notion record:** implements DEC-1 (closed, allowlisted beta); fixes RIFT-2 (phone ownership proof, no tenant data leakage)
- **Related:** ADR-0002, ADR-0011; PRD ON-1 … ON-8

## Context

The 30 Sep audit found that signup endpoints let a caller claim any phone number and revealed whether a number belonged to an existing tenant (RIFT-2). Ban hygiene forbids messaging numbers that have not messaged Rift first. The best onboarding in the market lets the user send the first text with a code in it, which proves the number and links the web session (Folk, Tomo, Pally, Fo, Lindy — Agent Flow Maps). Signed, single-use links that open Google consent directly reduce steps (Folk, Luzia).

## Decision

1. **Identity = a verified channel identity.** A WhatsApp number is verified only by an inbound message from that number — a **reverse OTP**: the user sends Rift a prefilled one-time code. Rift never sends a code *to* a number to verify it (confirmed by Adarsh, 2026-10-11, in place of a classic WhatsApp OTP).
2a. **Web sign-up, order D (Adarsh, 2026-10-12):** invite and plan check → "Sign in with Google" (sign-in only) creates the account → connect the AI plan (ADR-0016 §3) → Calendar and Gmail consent (ADR-0009 §2), which starts the first read → the last screen links WhatsApp with the same prefilled-code mechanism (item 2): "Say hi to Rift on WhatsApp" opens `wa.me` with a code; the inbound message proves the number and binds it. Google sign-in also satisfies the recovery identity (item 6). If the person never sends the WhatsApp code, Rift does not message them on WhatsApp (reply-first); it sends at most one reminder email with a signed resume link, and the account stays incomplete. **Such accounts are not deleted automatically** (Adarsh, 2026-10-12); the user can delete them any time.
2. **Website entry:** "Say hello" creates a `web_session` with a short random code (≥ 40 bits, 15-minute TTL, single use) and opens `wa.me/<number>?text=Hi Rift <code>`. The inbound message binds the session to the number.
3. **Allowlist** checked server-side on the first inbound message (DEC-1). For Google-first sign-up, the allowlist also accepts the invited email address or a single-use invite code, checked before any Google data is read; a non-invited Google sign-up stores nothing, revokes the token and shows the waitlist. Non-allowlisted numbers get one reply and a waitlist link; nothing about other users is revealed in any response.
4. **Signed action links** (connect Google, open portal, review memory): opaque random tokens stored hashed, bound to user + purpose + scopes, 10–15 minute TTL, single use, invalid after use or logout. No user data in the URL.
5. **Household linking:** an adult invites a partner by sharing an invite link through Rift; the partner must message Rift from their own number and confirm; both see what will be shared before it is shared.
6. **Both identities are required.** An account is complete only with **a verified WhatsApp number and a linked Google account** (no passkeys in v1). Google-first users link WhatsApp next (§2a); WhatsApp-first users link Google next. Google is how users sign in to the portal and how Rift reaches them by email if the Rift number is banned; number migration is always user-initiated (ADR-0002 §5).
7. **Secrets never enter through chat:** the gateway redacts detected secrets from every inbound message before storage or any model (ADR-0017 §Pasted secrets); vault items are added only through the secure form link (same single-use link rules as item 4).
8. **Account deletion and export** available from chat ("delete my data") with a confirmation step and from the portal.

## Consequences

- Positive: no number spoofing; no enumeration; no QR trap on phones; users stay reachable and can sign in after a WhatsApp outage.
- Negative: two identity steps (WhatsApp code + Google). Users without WhatsApp or a Google account cannot onboard (accepted for beta).


## As built (feat/onboarding, 2026-10-12)

Open sign-up replaces §2a's order D and §3's allowlist (Adarsh, 2026-10-12):

1. **No invite list.** Anyone can sign up from the website ("Get started", `/start`) or from the one link Rift sends an unknown number on WhatsApp (the gateway's reply now points to `SIGNUP_URL` instead of a waitlist; still one reply, still reply-first). The `invites` table and `check_invite` / `claim_invite` / `hold_invite` stay in the schema, unused by the portal.
2. **Step 1 — You:** first name, then **Continue with Google** (sign-in only) **or email** (6-digit code). Either creates the account; Google is not required. Identity = a Google account or an email address (`app.auth_identities`), plus the WhatsApp number from step 4.
3. **Step 2 — Connect your AI:** Anthropic (Claude) and/or OpenAI (ChatGPT), at least one (ADR-0016 §3).
4. **Step 3 — Connect apps (optional):** through Composio (ADR-0019); "Skip for now".
5. **Step 4 — WhatsApp:** unchanged reverse OTP (§1–2). Redeeming the code marks an account waiting at this step `active` (`redeem_link_code`), even if the portal tab was closed; the portal polls and shows "You're all set".

§6 changes accordingly: an account is complete with a verified WhatsApp number and **a Google account or an email address**. Progress is saved in `users.onboarding_step` (`plan`, `apps`, `whatsapp`); signing in again resumes there.

## As built (feat/auth-hardening, 2026-10-12)

1. **One account per person.** A verified email address belongs to one account (`app.user_emails`). Signing in with Google or an email code for an address an account already verified signs in to that account and adds the new sign-in method. Verified = proven by an email code, or a Google account Google is authoritative for (verified Gmail or Workspace); a new Google account with any other address confirms it by email code first. Unverified addresses never link. Emails are compared trimmed and lower-cased only (no Gmail dot/`+tag` folding).
2. **Email provider = Resend** (decided by the tech lead, 2026-10-12) for sign-in codes and reminders; a new sub-processor.
3. **Setup reminders replace §2a's "at most one reminder email with a signed resume link"** (tech lead, 2026-10-12): an account that stops setting up gets **two** emails, 24 h and 72 h after its last setup activity, then none. The link goes to sign-in, which resumes setup — no token that skips sign-in (a §4 signed link would expire long before a 24-hour email is read). Every reminder has a one-click "Stop reminders" link (RFC 8058) and respects bounces and complaints.
4. **§8 entry points:** the portal's `/account` has "Download my data" (account, sign-in methods, plans, apps, WhatsApp link; memory stays in chat, ADR-0011). "Delete my account" is **not offered for now** (Adarsh, 2026-10-12): it comes back with the purge job that removes the remaining data, the box workspace and Composio connections. The database function `app_private.delete_my_account` (marks the account deleted and closes every way in at once) is kept for it.

## As built (feat/otie-foundation, 2026-10-17): Otie sign-up

The product is now **Otie** (heyotie.com, portal app.heyotie.com). The locked MVP scope (2026-10-16, Part 3 Flows A–D, Part 6 A–B) replaces the 2026-10-12 order:

1. **Sign-in is Google or Microsoft only.**
   - The email-code screens are gone from the portal. The database functions (`issue_email_code`, `redeem_email_code`) and existing email identities stay. Accounts that signed up with an email code alone can no longer sign in: founder input needed.
   - **Microsoft** uses OpenID Connect on the Microsoft identity platform v2.0 `common` endpoint: code + PKCE, `state` in a signed cookie, `nonce`, `response_mode=query`, and scopes `openid email profile` only. The ID token from the token endpoint is checked for issuer `https://login.microsoftonline.com/{tid}/v2.0` matching its own `tid`, audience, expiry and nonce. The subject is `tid:oid`.
   - Microsoft's `email` claim is not guaranteed to be verified. An address links or claims an account only with `xms_edov` (configure the optional ID-token claims `email` and `xms_edov` in the app registration). Google keeps its rule: verified Gmail or Workspace.
   - An unverified address (Google or Microsoft) can still sign in and sign up. It never links to or claims an existing account. It used to be confirmed by email code; that path went with the email UI.
2. **The steps depend on the role in the family** (ADR-0021; `apps/web/lib/steps.ts`), each under `/start/…`, saved in `users.onboarding_step` (enum `signup_step`):

   | Role | Steps |
   |---|---|
   | Parent who starts the family (admin) | sign in → WhatsApp → accounts (mail and calendars, at least one) → AI plan → what I learned (the profile scan, ADR-0023: queued at the accounts step, read and extracted on the person's own plan; review, save or carry on) → personality and colour → family (invites, child profiles) → school logins (placeholder, saving off) → done |
   | Second parent (co-admin, Flow B) | the same up to personality, then sharing (what the family sees from each account) → done |
   | Child with a phone (Flow C) | sign in → WhatsApp → personality → done |

   The last step makes the account `active`. Accounts still setting up from the old order resume at WhatsApp, the first step now.
3. **WhatsApp is step 2, not the last step.**
   - The message is "Hi Otie, link my family. Code OT-K7QM-4F2X". It is the same 8-character Crockford code (40 bits, 15 minutes, single use, stored as an HMAC); the `OT-` prefix is display only.
   - `link_whatsapp` replaces `redeem_link_code`. It no longer finishes sign-up; the portal moves the person on.
   - It reports `expired` and `taken` (the number belongs to someone else), and the portal shows both. A wrong code gets an answer in WhatsApp only.
   - A linked person still setting up gets a fixed "finish setting up" reply with the sign-in link, not a turn.
4. **Invites (Flows B, C, E6)** are ADR-0021: `/join/:token` shows the family, the inviter and the role. Someone signed out accepts with any sign-in the portal has: Google, Microsoft or email (the 6-digit code). Each saves the invite in the same signed cookie and ends in `finishSignIn`, which redeems it. If none is on, the page says so instead of showing no button (OT-058, 2026-11-09: staging had only email on, and the page showed no button).
   - Accepting before signing in keeps the token in a signed cookie for 30 minutes. The Google/Microsoft callback redeems it for the signed-in person.
   - Expired or revoked links get their own page with "Ask for a new invitation", which asks the parent in WhatsApp.
5. §5 is built as ADR-0021 (household linking by invite link), but the partner signs in to the portal rather than confirming in chat.

## Amendment: a parent's own WhatsApp (ADR-0030, 2026-10-21)

This ADR's identity rules are about the person's chat with the **Otie number**. Linking a parent's **own** WhatsApp as a read-only device (ADR-0030) is not an identity step and verifies nothing. It first relied on this ADR (the linked account had to be the number the person verified here). Since 2026-10-22 (Adarsh, ADR-0030 §1) a parent may link any phone they have in hand, so it no longer depends on the verified number: only Otie's own number and an account already live in Otie are refused. Otie still never messages anyone first, and that link never sends at all. §7 (secrets never enter through chat) applies: pasted secrets in picked groups are redacted before storage.

## References

- Notion: Agent Flow Maps (Eight patterns for the Rift portal), RIFT-2 audit finding
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) (session and token requirements; also the basis of Google's CASA)

**Email sign-in restored (Adarsh, 2026-10-18).** "Continue with email" (`/signin/email`, a 6-digit code) is back next to Google and Microsoft until their app registrations exist. A checked code counts as a verified address for account linking.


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

## References

- Notion: Agent Flow Maps (Eight patterns for the Rift portal), RIFT-2 audit finding
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) (session and token requirements; also the basis of Google's CASA)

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

## References

- Notion: Agent Flow Maps (Eight patterns for the Rift portal), RIFT-2 audit finding
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) (session and token requirements; also the basis of Google's CASA)

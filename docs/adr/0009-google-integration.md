# ADR-0009: Integrate Google directly (own OAuth, multi-account, push + reconciliation) and start verification now

- **Status:** Proposed
- **Date:** 2026-10-11
- **Deciders:** Adarsh
- **Notion record:** supersedes the open vendor question in DEC-9 and the Pipedream choice in DEC-13 for this codebase; keeps DEC-13's "Google only in v1" and DEC-16's multiple accounts
- **Related:** RIFT-1, RIFT-3 (Pipedream token leak, webhook auth), RIFT-21 (multi-account), RIFT-35 (school mail)

## Context

- v1 connectors are Gmail and Google Calendar only, with multiple accounts per user (DEC-13, DEC-16).
- Pipedream: source-available licence; Workday announced an acquisition (2025-11-19); the prior integration leaked its project token into tenants. Composio: managed, MIT SDK, tokens held by a vendor. Nango: Elastic-2.0.
- Google verified on 2026-10-11: `gmail.readonly` and `gmail.modify` are **restricted** (OAuth verification + annual CASA assessment); `gmail.send` is **sensitive**; Calendar scopes are not restricted. Unverified apps: **100 users for the lifetime of the project, never reset**. "Testing" status expires grants after 7 days. 100 refresh tokens per account per client. Gmail `watch` must be renewed at least every 7 days (Google recommends daily); Calendar channels never auto-renew; both push systems can drop notifications. A vendor's verified app does not remove Rift's own obligations for data it stores.

## Decision drivers

1. Credential custody inside Rift's security boundary.
2. Multiple accounts per user with clear labels.
3. Reliable change detection for proactive features.
4. Passing Google verification on the critical path.

## Decision

1. **Own the OAuth flow** with `googleapis` / `google-auth-library`: authorization code + PKCE, `access_type=offline`, `include_granted_scopes=true` (incremental), `login_hint`, state bound to a single-use connect intent. Refresh tokens envelope-encrypted (ADR-0007).
2. **Scopes in two steps (onboarding order D, Adarsh 2026-10-12; was one Town-style consent at sign-up).** Step 1, "Sign in with Google", asks only `openid email profile`. Step 2, after the user has connected their AI plan, asks Calendar and Gmail together as an incremental grant (`include_granted_scopes=true`), so the first read runs at once on the user's own plan and the morning brief works from day one. Only people who completed the plan step use up places under Google's 100-account cap.

   **Gmail timing (Adarsh asked for a recommendation, 2026-10-12):** ask Gmail at step 2 for wave 1 — school and bill mail is core to the brief, and order D means only committed users consume cap places. The `signup_gmail` flag turns off automatically at **80 Google accounts** granted Gmail (headroom for testers) or whenever verification and CASA aren't done for the next wave; from then on Gmail is asked in context, the first time the user wants a mail feature.

   Scopes (step 2 unless noted):

   | Requested at Google sign-up | Purpose | Classification |
   |---|---|---|
   | `openid`, `email`, `profile` (step 1) | Sign-in, recovery identity | non-sensitive |
   | `calendar.events` (read/write own events) | Morning brief, first run, reminders, family events | not restricted (sensitivity confirmed in Cloud Console) |
   | `gmail.readonly` | First run, school mail, briefs | **restricted** — behind flag `signup_gmail` until verification + CASA, or while under the 100-account cap for wave 1 (Q20) |
   | `contacts.readonly` (optional) | Know who people are | sensitive — include only if the first run uses it |

   Added later, incrementally (`include_granted_scopes=true`): `gmail.send` when send-on-approval ships; extra Google accounts through the in-chat connect link (ADR-0015).
   - **Granular consent:** Google shows checkboxes when an app asks for more than one non-sign-in scope, and users may grant Calendar but not Gmail. Rift reads the granted scopes from the token response, enables only the matching features, shows "Gmail not connected — connect when you want mail in your brief", and re-asks only when the user tries a mail feature (Google's guidance).
   - **Consent screen copy and the in-app explanation before it** say in plain words what each permission is for (Google requires explaining before asking).

3. **Multi-account:** `connected_account` rows per Google account with a user-chosen label (personal / work / client); every tool call names an account id; the agent never mixes accounts silently.
4. **Change detection:** Gmail `users.watch` → Pub/Sub push (OIDC-verified) renewed daily; Calendar `events.watch` channels renewed before expiry; both feed a sync workflow using `historyId` / `syncToken`; a daily reconciliation sync covers dropped pushes.
5. **Tools, not raw APIs:** the agent sees typed tools (`calendar_list`, `calendar_upsert`, `mail_search`, `mail_read`); tokens are resolved server-side; mail bodies are returned as untrusted, fenced content.
6. **Verification plan (P0, starts in M0):**
   - Separate GCP projects: `rift-dev` (developers, staging) and `rift-prod` (users only).
   - Submit `rift-prod` for brand + sensitive-scope verification early; start restricted-scope verification and CASA as soon as the mail feature design is stable.
   - Ship calendar-based features first; mail-dependent features (WK-1 mail part, WK-3, FM-3) wait for verification.
   - Publish privacy policy with the Google API Services User Data Policy "Limited Use" disclosure; no human reads user mail without explicit consent; no training on Google user data.
7. **Google data and user-connected AI plans (Q17):** Gmail/Calendar-derived content may be passed to the user's own Claude/ChatGPT session in their box (risk accepted by Adarsh, 2026-10-11; founders' sign-off pending). Those consumer plans may train on it unless the user opts out, which sits uneasily with Google's rule against transferring user data to train AI models beyond that user's own. The connect flow nudges users to turn training off; the verification submission must describe this flow accurately.
8. **Verification is about scopes, not days.** Any Gmail read scope (`gmail.readonly`, even `gmail.metadata`) is restricted, so reading 1 day or 90 days needs the same verification + CASA beyond 100 accounts. Before verification: calendar-only first run; or **forwarding** (the user sets a Gmail filter forwarding chosen mail to their Rift address — no Gmail scope; needs an inbound mail service, region to confirm); or stay under the 100-account unverified cap with Google's warning screen.
9. **First-run read** (PRD §6.1a) runs as an automation: metadata first, few full bodies, 90 days, results as proposed facts with sources.
10. **Other apps** go through Composio from the toolhost ([ADR-0019](0019-app-connectors.md)); Google stays direct.

## Consequences

- Positive: no third-party token custody; no project-token leak class; full control of sync semantics.
- Negative: we build and maintain OAuth, push renewal and sync; CASA cost and time are on Rift's critical path regardless of vendor.
- Follow-ups: verification ticket (Adarsh, M0); sync reliability tests; re-consent flow for revoked tokens.


## As built (feat/onboarding, 2026-10-12)

- **Google is sign-in only in v1 (Adarsh, 2026-10-12).** "Continue with Google" asks `openid email profile` and keeps no Google token. The portal asks for no Google data scopes at all: the two-step consent in §2 and the `signup_gmail` flag are not built.
- **Google Calendar and Gmail connect through Composio** (ADR-0019) as two separate cards on the optional apps step (step 3). Composio holds those tokens; `connected_accounts` stores only the toolkit and Composio's account id. §1 (own OAuth for data), §2 and §4 (Rift's own push/sync) stay on file for when Rift moves to its own verified Google app; until then Composio-managed auth is for dev and staging, and production uses Rift's own Google OAuth app as a custom Composio auth config so the consent screen says "Rift".
- **Change detection by polling (ADR-0034, 2026-11-02).** Until §4's push exists, new mail is found by the toolhost polling each mailbox through Composio every 5 minutes, for mail alerts.

## References

- [platform-constraints.md §4](../research/platform-constraints.md)
- [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Restricted scopes](https://support.google.com/cloud/answer/13464325) · [User cap](https://support.google.com/cloud/answer/15549945) · [Gmail push](https://developers.google.com/workspace/gmail/api/guides/push) · [Calendar push](https://developers.google.com/workspace/calendar/api/guides/push)
- Pattern references (MIT): [taylorwilsdon/google_workspace_mcp](https://github.com/taylorwilsdon/google_workspace_mcp), [nspady/google-calendar-mcp](https://github.com/nspady/google-calendar-mcp)

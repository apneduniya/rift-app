# ADR-0011: Build the portal on Next.js 16.4 App Router with Cache Components, a data access layer, and Better Auth

- **Status:** Accepted (Adarsh, 2026-10-12, go-ahead to build)
- **Date:** 2026-10-11
- **Deciders:** Adarsh
- **Notion record:** to be logged; respects DEC-3 (no dashboard screen without a written job)
- **Related:** RIFT-25 (Google sign-in), RIFT-43 (connections), RIFT-44 (routines), PRD §6.8

## Context

Verified 2026-10-11: Next.js 16.4.0 is current stable with React 19.3; Turbopack is the default bundler; `proxy.ts` replaces `middleware.ts` and should do optimistic cookie checks only; Cache Components (`"use cache"`) is recommended for every app and becomes the default in Next 17; data fetching is dynamic by default. The official auth guide recommends an auth library, Server Actions for forms, cookie sessions, and authorisation centralised in a server-only Data Access Layer (DAL). Self-hosting via Docker/Node supports every feature; multi-instance hosting needs a shared cache handler, a fixed `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, and a `deploymentId`. Next.js ships version-matched docs in `node_modules/next/dist/docs/` and manages an `AGENTS.md` block for coding agents.

## Decision

- **Framework:** Next.js 16.4, App Router only, React Server Components by default, `"use client"` only at interactive leaves. `cacheComponents: true` with `partialPrefetching: true`.
- **Caching rule:** nothing user-scoped is cached with `"use cache"` unless the cache key includes the user id and the data is not sensitive; per-user pages are dynamic. Static marketing/legal pages are cached.
- **Auth:** Better Auth (MIT) with:
  - **WhatsApp magic link** (also proves the WhatsApp side; ADR-0015 reverse OTP): the user asks Rift "open my portal" (or taps a link Rift sends in an existing conversation); the link carries a single-use, 10-minute token bound to the user.
  - **Google sign-in** (RIFT-25) is also the default **sign-up** (ADR-0015 §2a): one consent for sign-in plus Calendar and Gmail scopes (ADR-0009 §2), `access_type=offline`. The refresh token from that flow is stored only as an envelope-encrypted `connected_account` (ADR-0007), never in the auth library's own account table. For a WhatsApp-first user, Google sign-in links to the same user only after phone ownership is proven.
  - **No passkeys in v1** (Adarsh, 2026-10-11). **Google sign-in is required** for every user; it is the non-WhatsApp way into the portal if WhatsApp is unavailable (ADR-0002 §5).
  - Cookie sessions (httpOnly, Secure, SameSite=Lax), rotation, server-side revocation.
- **Authorisation:** `proxy.ts` does optimistic session-cookie checks and redirects only. All authorisation lives in `packages/db` DAL functions marked `import "server-only"`, which set `app.user_id` for RLS. Every Server Action re-validates the session and input (zod) because Server Actions are public endpoints. React Taint APIs on token-bearing objects.
- **UI:** Tailwind CSS v4 + shadcn/ui in `packages/ui`; accessible by default (WCAG 2.2 AA); designed mobile-first at 360 px width (users arrive from WhatsApp on phones).
- **No web chat in v1** (Adarsh, 2026-10-11): WhatsApp is the only chat channel. The portal is for onboarding, connections, permissions, routines, vault and data controls. **Memory in the portal is import-only** (Adarsh, 2026-10-12): users can upload memories to import; they cannot view, correct, update or export memory there. Review and correction happen in chat (PRD MM-2). Web chat can be added later through the `web` channel adapter without touching the agent.
- **Webhooks and callbacks** (`/api/hooks/gmail`, `/api/hooks/calendar`, `/api/oauth/google/callback`) are Route Handlers that verify, persist and enqueue via the DBOS client — no business logic inline.
- **Self-hosting:** Docker on ECS Fargate (ADR-0012) with `output: "standalone"`, shared cache handler when >1 instance, fixed Server Actions key, `deploymentId` from the image tag.
- **Agent guidance:** keep Next.js's managed `AGENTS.md` block; coding agents read `node_modules/next/dist/docs/` before writing Next.js code.

## Consequences

- Positive: follows current official guidance; small client bundles; clear security boundary (DAL + RLS).
- Negative: Cache Components is new; team must learn its rules. Mitigated by the default-dynamic posture.


## As built (feat/onboarding, 2026-10-12)

- `apps/web` is Next.js 16.4 with `cacheComponents` and `partialPrefetching`; every signed-in page reads the session inside `<Suspense>`. `output: "standalone"` only when `NEXT_OUTPUT=standalone` (Docker), so local `next start` works.
- **Auth is a small own implementation, not Better Auth.** Better Auth wants to own its user, session and account tables through a plain adapter; Rift's `app.users` has forced RLS and no email column, and the portal may look across users only through `SECURITY DEFINER` functions. Built instead: `app.auth_identities` (Google subject or email → user, via `resolve_auth_identity`), `app.web_sessions` (SHA-256 of a random cookie token, server-side revocation, via `resolve_web_session`), and email sign-in codes (`issue_email_code` / `redeem_email_code`). Cookie rules, the server-only DAL (`apps/web/lib/dal.ts`), the optimistic-only `proxy.ts` and zod-validated Server Actions follow this ADR. See `apps/web/README.md`.
- **Google sign-in is no longer required**: email sign-in (6-digit code) is an equal alternative (Adarsh, 2026-10-12). Google sign-in asks no data scopes (ADR-0009 as built).
- **Email provider = Resend** (decided by the tech lead, 2026-10-12): `packages/email` (official `resend` SDK behind a small `EmailSender` interface) sends sign-in codes and setup reminders; development without a key uses a dev outbox and shows the code on screen. Resend is a new sub-processor (docs/security/threat-model.md). The WhatsApp magic link is not built yet.
- **Auth hardening (feat/auth-hardening, 2026-10-12):** one account per person (a verified address belongs to one user; Google and email sign-in link through `sign_in_identity`), session rotation on sign-in, 7-day absolute and 24-hour idle session limits, sign out everywhere, Postgres rate limits, Origin checks on state-changing route handlers, security headers. CSP is **not** nonce-based: nonces need every page rendered per request, which conflicts with Cache Components and Partial Prefetching above; `script-src` keeps `'unsafe-inline'` for Next.js's inline scripts. Audit and open items: `apps/web/README.md` → Security. No shadcn/`packages/ui` yet: the portal's few components live in `apps/web/app/_components`.

## As built (feat/otie-foundation, 2026-10-17)

- **Otie.** The portal is rebranded (Espresso/Cinnamon/Cream/Sage/Paper/Coral tokens in `globals.css`, assets from heyotie.com/brand in `public/brand`). Primary buttons and text are Espresso; Cinnamon is an accent colour only, since white on Cinnamon is below AA. Geist stays: the demo's Manrope is OFL, which is outside the licence allowlist.
- **Sign-in is Google or Microsoft** (OpenID Connect, ADR-0015 as built 2026-10-17); the email-code UI and its routes are removed. Each button shows only when its client id or dev fake is configured (`MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`, redirect URI `${PUBLIC_URL}/api/oauth/microsoft/callback`).
- **Routes:**
  - sign-up moved from `/onboarding/*` to role-aware `/start/*` steps (old paths redirect to `/signin`);
  - `/join/:token` (public) and `/family` (Family and access) are new;
  - `proxy.ts` gates `/start/:path+`, `/family` and `/account` optimistically. `/start` and `/join` stay public.
- **Authorisation** for families and invites lives in database functions (ADR-0021). Server Actions only re-check the session and validate input.

> **Correction (2026-10-20, ADR-0028).** Geist is also SIL OFL 1.1, so the reason given above didn't hold. ADR-0028 now allows OFL 1.1 for self-hosted font files.

## Amendment: the Otie UI (approved 2026-10-18, PR #17)

This amends an Accepted ADR. It replaces the "Otie" brand bullet of the 2026-10-17 section.

- **What was approved.** Shaurya's Otie onboarding and portal UI was approved on 18 Oct 2026 and handed over in PR #17. The pinned reference copy is `docs/design/otie-ui-prototype/` (`1c8a311`). That approval is the brand ruling. The portal adopts its palette and look:
  - warm-grey canvas `#F1F0EC` and near-black ink `#1C1917`
  - sky accent: `#38B6F0` for fills, `#0E7DB8` for text and focus
  - white cards, black primary buttons, and architectural hairlines
  - Otie poses and a speech bubble in the page head
- **Fonts.** Inter and Instrument Serif, self-hosted through `next/font` (ADR-0028). They replace Geist.
- **Member colours.** The 8 `member_colour` enum names stay, because they are also written onto Google and Outlook events (ADR-0022). Their shades are restyled to the prototype's six and two more in the same style:
  - sky `#3a74c9`, teal `#2e9466`, gold `#c97a26`, plum `#a8509a`, coral `#e58c75` and sage `#a2aa8c` (the prototype's Blue, Green, Amber, Plum, Coral and Sage)
  - cinnamon `#a0612f` and rose `#b8466d` (new)

  Initials are white where white is AA (sky, plum, cinnamon, rose) and dark ink where it isn't (teal, gold, coral, sage). Member colour is never the only way to tell who owns an item: the name is always shown.

  The calendar colours are unchanged. `MEMBER_COLOUR_HEX` keeps the earlier AA shades, which are now the `--color-member-*-text` tokens. Mapping the new fills to Google would give two members the same colour.
- **AA adjustments to the prototype.**
  - The focus ring and switch fill use `#0E7DB8` (4.5:1), not `#38B6F0` (2.0:1 on the canvas).
  - Muted 13px text uses a darker grey than the prototype's `#78716C` (4.2:1 on the canvas).
- **Drawers are search params on existing pages**, never new nested paths (`?item=`, `?member=`, `?edit=`, `?focus=`). A new path would miss the header rules in `next.config.ts`, the exact matchers in `proxy.ts` and the `?next=` allowlist.
- **The CSP is unchanged.** New components use no `style` attributes; motion is CSS only. Details: [Otie UI integration](../design/otie-ui-integration.md) §2 and §8.

## References

- [platform-constraints.md §1](../research/platform-constraints.md)
- [Next.js 16.4](https://nextjs.org/blog/next-16-4) · [Authentication guide](https://nextjs.org/docs/app/guides/authentication) · [Data security](https://nextjs.org/docs/app/guides/data-security) · [Self-hosting](https://nextjs.org/docs/app/guides/self-hosting) · [AI agents guide](https://nextjs.org/docs/app/guides/ai-agents)
- [Better Auth](https://github.com/better-auth/better-auth) (MIT)

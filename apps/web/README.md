# @rift/web — the sign-up portal

Next.js 16.4 (App Router, Cache Components, Partial Prefetching), React 19, Tailwind v4. Mobile-first at 360 px, WCAG 2.2 AA. ADR-0011 (portal), ADR-0015 (identity and sign-up), ADR-0016 §3 (connecting a plan), ADR-0019 (apps through Composio).

## The flow (open sign-up, 2026-10-12)

| Step              | Route                                | What happens                                                                                                                                                                                                                                                                                                                |
| ----------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —                 | `/`                                  | What Rift is · **Get started** · sign in                                                                                                                                                                                                                                                                                    |
| 1 You             | `/start` → Google, or `/start/email` | First name, then **Continue with Google** (sign-in only: `openid email profile`) or **Use email instead** (6-digit code). Either creates the account (`app.users`, status `onboarding`, step `plan`) and a session                                                                                                          |
| 2 Your AI         | `/onboarding/ai`                     | Two cards, Anthropic (Claude) and OpenAI (ChatGPT); connect one or both through the box agent (`/auth/start`, `/auth/code`, `/auth/status`). Claude: provider page + paste the code; OpenAI: device code. Free/Go plans are refused. "Share with my household" (off by default)                                             |
| 3 Apps (optional) | `/onboarding/apps`                   | Catalog in `lib/apps.ts` (Google Calendar, Gmail, Outlook, Notion, Todoist; Apple Calendar coming soon; Outlook first for Outlook/Hotmail addresses). One tap → Composio's hosted sign-in → `/api/apps/callback` → `app.connected_accounts` (provider `composio`, toolkit, Composio account id, no token). **Skip for now** |
| 4 WhatsApp        | `/onboarding/whatsapp`               | 8-character reverse-OTP code (15 min), **Open WhatsApp** (`wa.me/<number>?text=Hi Rift! My code is …`, QR on desktop, copy fallback). The gateway redeems it; `redeem_link_code` marks the account active                                                                                                                   |
| Done              | `/onboarding/done`                   | You're all set · Open WhatsApp                                                                                                                                                                                                                                                                                              |

Every step saves `app.users.onboarding_step`; signing in again resumes there. Legal placeholders: `/privacy`, `/terms`.

## Auth: why not Better Auth

ADR-0011 names Better Auth. It wants to own its user, session and account tables through a plain adapter, while Rift's `app.users` has forced RLS, no email column, and cross-user lookups only through `SECURITY DEFINER` functions. So the portal uses a small own implementation instead, keeping ADR-0011's rules:

- Google: authorization code + PKCE + nonce, sign-in scopes only; the ID token comes straight from Google's token endpoint over TLS, so its claims are checked (issuer, audience, expiry, nonce, verified email) without a signature check. No Google token is kept.
- Email: 6-digit code, keyed hashes only, 10-minute life, 5 tries, 5 codes an hour per address (`issue_email_code` / `redeem_email_code`). No email provider is chosen yet: development shows the code on screen and logs it; deployed environments report email sign-in as unavailable until a sender is added (needs an ADR).
- Sessions: random 256-bit cookie token (`rift_session`, `__Host-` over HTTPS; httpOnly, SameSite=Lax, 30 days); only its SHA-256 is stored (`app.web_sessions`); sign-out revokes it server-side.
- `lib/dal.ts` (server-only) is the only place that reads the session; it re-checks the database on every request. `proxy.ts` only does an optimistic cookie check. Server Actions re-validate the session, the step and their input (zod).
- Short-lived signed cookies (HMAC, `WEB_COOKIE_KEY`) carry the step-1 name, the pending email address, the OAuth state + PKCE verifier, and the pending Composio connection.

## Environment

| Variable                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                             | as `rift_app`                                                                                                                                                                                                                                                                                                                                                                                             |
| `CODE_HASH_KEY`                            | same key as the gateway (link codes)                                                                                                                                                                                                                                                                                                                                                                      |
| `WEB_COOKIE_KEY`                           | ≥ 32 chars                                                                                                                                                                                                                                                                                                                                                                                                |
| `PUBLIC_URL`                               | e.g. `http://localhost:3000`; HTTPS turns on secure cookies                                                                                                                                                                                                                                                                                                                                               |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | redirect URI `${PUBLIC_URL}/api/oauth/google/callback`                                                                                                                                                                                                                                                                                                                                                    |
| `BOX_AGENT_URL`, `BOX_AGENT_TOKEN`         | server-side only (one box agent until the box manager exists)                                                                                                                                                                                                                                                                                                                                             |
| `COMPOSIO_API_KEY`                         | server-side only; never sent to the browser or logged                                                                                                                                                                                                                                                                                                                                                     |
| `COMPOSIO_AUTH_CONFIG_<TOOLKIT>`           | per environment, e.g. `COMPOSIO_AUTH_CONFIG_GMAIL`, `…_GOOGLECALENDAR`. Production uses Rift's own OAuth apps as custom auth configs; if unset outside production, a Composio-managed one is used                                                                                                                                                                                                         |
| `RIFT_ENV=production`                      | refuses Composio-managed auth                                                                                                                                                                                                                                                                                                                                                                             |
| `RIFT_WHATSAPP_NUMBER`                     | Rift's number (`+999…` in development)                                                                                                                                                                                                                                                                                                                                                                    |
| Dev only                                   | `RIFT_DEV_FAKE_GOOGLE=1` (fake account picker; also on without a Google client outside production) · `RIFT_DEV_FAKE_PLAN=1` (a "Dev: I'm already connected" button) · `RIFT_DEV_EMAIL_CODES=1` (show email codes) · `RIFT_DEV_FAKE_APPS=1` (connect without Composio; also on without `COMPOSIO_API_KEY` outside production) · `RIFT_WA_SIM_URL` (WhatsApp links open the simulator as a new fake person) |

## Run

```bash
pnpm dev:up                         # whole stack; portal on http://localhost:3000/start
pnpm --filter @rift/web dev         # portal alone with hot reload (needs the env above)
pnpm --filter @rift/web test        # Vitest + Testcontainers (Docker)
RIFT_SHOTS=/tmp pnpm --filter @rift/web e2e   # Playwright against a running dev stack (~15 s)
```

Docker images build with `NEXT_OUTPUT=standalone`.

## UI

- Building blocks live in `app/_components/ui.tsx`: `Screen` (logo header, thin 4-step progress bar, content column, primary action pinned to the thumb zone on phones, quiet footer, and a `dev` strip for development-only shortcuts), `Group`/`LogoTile`/`StatusChip` rows, `ChatPreview` and `Notice`. Tokens are in `app/globals.css`; icons are `lucide-react`.
- Mobile first (390 px), one 440 px column on desktop; the home and WhatsApp screens use a second column on wide screens (chat preview, QR code).
- Logos are files in `public/logos/`, never loaded from third parties at render time: the Anthropic symbol and OpenAI Blossom from their press kits (unaltered, with "Claude by Anthropic" / "ChatGPT by OpenAI" in words and no partner wording), and app logos from each Composio toolkit. Refresh app logos after changing the catalog: `COMPOSIO_API_KEY=… node apps/web/scripts/fetch-app-logos.ts`, then point `logo` in `lib/apps.ts` at the file. Apple Calendar shows a neutral calendar glyph (Apple's icon isn't licensable for this).

## Gaps

- No email sender yet (dev shows the code). No box manager: every sign-in goes to `BOX_AGENT_URL`. No "Tell me when it's ready" for coming-soon apps. Google and email are separate identities (the same address via both makes two accounts). Composio's connected account status is refreshed when the apps page loads, not by webhook.

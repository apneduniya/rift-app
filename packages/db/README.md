# @rift/db

Postgres schema, migrations and the data access layer (ADR-0007, ADR-0015).

- **Schema:** Drizzle tables in the `app` schema (`src/schema`). Every user-owned table has row-level security, forced for table owners too.
- **Roles:** migrations run as a `BYPASSRLS` migration role; services connect as `rift_app`, which never bypasses RLS. Ops give `rift_app` a login and password outside migrations.
- **DAL:** `withUser(db, userId, fn)` runs `fn` in a transaction where RLS sees only that user (`set_config('app.user_id', …, true)`, so nothing leaks to the next use of a pooled connection). `withSystem` has no user, so protected tables return nothing.
- **System entry points** (`SECURITY DEFINER`, in `app_private`): `resolve_identity`, `check_invite`, `claim_invite`, `hold_invite`, `issue_link_code`, `redeem_link_code`, `resolve_auth_identity`, `resolve_web_session`, `touch_web_session`, `sign_in_identity`, `hit_rate_limit`, `delete_my_account`, `ensure_my_household`, `issue_email_code`, `redeem_email_code`, `due_setup_reminders`, `stop_setup_reminders`, `suppress_email`. They are the only way the app role touches invites and WhatsApp link codes, which it cannot read directly, and the only cross-user lookups the portal makes (Google subject or email → user, session token hash → user). Redeeming a WhatsApp code also finishes web sign-up for an account waiting at the `whatsapp` step (status `active`, `onboarding_step` null).
- **Portal sign-in** (`auth_identities`, `user_emails`, `web_sessions`, `email_codes`, `rate_limits`): the Google subject or email address a user signs in with, one-time email codes (keyed hashes only, 5 tries, 5 codes an hour per address), and portal sessions stored as the SHA-256 of the cookie token (absolute expiry, idle timeout via `last_seen_at`, revoked server-side with `revoked_at`) (ADR-0011).
- **One account per person:** `user_emails` (primary key on the trimmed, lower-cased address) holds verified addresses only; `sign_in_identity` signs a known identity in, links a new identity to the account that owns its verified address, or creates the account — serialised with advisory locks, with `(provider, subject)` and the address unique. The app role cannot insert `auth_identities` itself.
- **Email** (`email_sends`, `email_suppressions`): setup reminders sent per user and kind (claimed before, stamped after sending), and addresses that bounced, complained or are suppressed (system-only, from the Resend webhook).
- **WhatsApp auth state** (`wa_auth`): the Baileys creds and Signal keys of each Rift number, one row per key, stored only as `@rift/crypto` envelopes made by the gateway (ADR-0002 §2, ADR-0007). System-only: RLS forced, no policies, no table grants; reached through `gw_wa_auth_get/set/delete/clear` (`waAuthGet` … `waAuthClear`).
- **Household boxes** (`boxes`, ADR-0016 §1a, §8): one live box per household, its provider (`driver`, `external_id`), status, endpoint and last use, and `secret_envelope` (an `@rift/crypto` envelope of the box agent token and route secrets, bound to the row id). System-only: RLS forced, no policies, no grants. `box_ensure_mine` (`ensureMyBox`) and `box_for_turn` (`boxForTurn`: own connected plan first, else one shared with the household) act for the current user; `box_get`, `box_save`, `box_touch`, `boxes_idle`, `boxes_stale`, `box_signed_in` are the box manager's system paths.
- **Reactions, edits, deletes** (`messages.reaction`, `revision_of`, `deleted_at`): a reaction is its own row on the reacted message (`[reacted 👍]`, in and out). `gw_edit_inbound` (`recordEdit`) replaces an unanswered message's text in place, or records the new text of an answered one as a separate row with `revision_of`; author only, gated like `gw_record_inbound`. `gw_redact_inbound` (`redactInbound`) wipes text and media of a message deleted for everyone (and its edited copies), keeping `deleted_at`; it is not gated on verification or group state, so a delete always redacts.
- **Migrations import:** `runMigrations` lives at `@rift/db/migrate`, not the package root, so apps that bundle `@rift/db` (the portal) don't pull in migration files.
- **Codes** (invites, reverse-OTP link codes, email sign-in codes) are stored only as HMAC-SHA256 hashes (`hashCode`); the key lives in the secret store.

## Migrations

```bash
pnpm --filter @rift/db db:generate             # after changing src/schema
pnpm --filter @rift/db exec drizzle-kit generate --custom --name=<name>   # hand-written SQL (roles, functions, grants)
MIGRATION_DATABASE_URL=… pnpm --filter @rift/db db:migrate
```

New tables need RLS policies in the schema, a `FORCE ROW LEVEL SECURITY` line and explicit grants in a security migration, and tests in `src/rls.test.ts`.

## Tests

`pnpm --filter @rift/db test` starts Postgres 18 + pgvector with Testcontainers (Docker required), migrates as superuser and runs every test as `rift_app`.

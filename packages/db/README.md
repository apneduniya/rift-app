# @rift/db

Postgres schema, migrations and the data access layer (ADR-0007, ADR-0015).

- **Schema:** Drizzle tables in the `app` schema (`src/schema`). Every user-owned table has row-level security, forced for table owners too.
- **Roles:** migrations run as a `BYPASSRLS` migration role; services connect as `rift_app`, which never bypasses RLS. Ops give `rift_app` a login and password outside migrations.
- **DAL:** `withUser(db, userId, fn)` runs `fn` in a transaction where RLS sees only that user (`set_config('app.user_id', …, true)`, so nothing leaks to the next use of a pooled connection). `withSystem` has no user, so protected tables return nothing.
- **System entry points** (`SECURITY DEFINER`, in `app_private`): `resolve_identity`, `check_invite`, `claim_invite`, `hold_invite`, `issue_link_code`, `redeem_link_code`, `resolve_auth_identity`, `resolve_web_session`, `ensure_my_household`, `issue_email_code`, `redeem_email_code`. They are the only way the app role touches invites and WhatsApp link codes, which it cannot read directly, and the only cross-user lookups the portal makes (Google subject or email → user, session token hash → user). Redeeming a WhatsApp code also finishes web sign-up for an account waiting at the `whatsapp` step (status `active`, `onboarding_step` null).
- **Portal sign-in** (`auth_identities`, `web_sessions`, `email_codes`): the Google subject or email address a user signs in with, one-time email codes (keyed hashes only, 5 tries, 5 codes an hour per address), and portal sessions stored as the SHA-256 of the cookie token, revoked server-side with `revoked_at` (ADR-0011).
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

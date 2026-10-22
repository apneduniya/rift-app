# ADR-0007: Use Postgres (self-run in v1, RDS later) with pgvector, Drizzle and row-level security; KMS envelope encryption for secrets; S3 for media

- **Status:** Accepted (Adarsh, 2026-10-12, go-ahead to build)
- **Date:** 2026-10-11
- **Deciders:** Adarsh
- **Notion record:** to be logged
- **Related:** ADR-0006, ADR-0008; RIFT-1 (tenant credential isolation), RIFT-34 (household privacy)

## Context

Rift stores highly personal data: chats, email-derived facts, calendars, health logs, OAuth refresh tokens and WhatsApp session keys. A 30 Sep audit found a vendor token readable by every tenant (RIFT-1). Households share some data and must not see each other's private data (DEC-17). DBOS needs Postgres. Memory needs vector search with provenance.

## Decision drivers

1. Tenant isolation enforced by the database, not only application code.
2. Secrets unreadable from a database dump alone.
3. One operational store at beta scale.
4. Type-safe schema and migrations.

## Decision

- **Database:** PostgreSQL (latest major) with `pgvector`; separate schemas `app` and `dbos`. **v1:** runs in a container on the single server with encrypted EBS, continuous WAL archiving to S3 and point-in-time restore (ADR-0012 "v1 deployment"). **Later:** Amazon RDS Multi-AZ with PITR. The application cannot tell the difference.
- **ORM and migrations:** Drizzle ORM + drizzle-kit migrations, reviewed SQL committed to the repo. RLS policies defined in migrations.
- **Tenancy:** every user-owned row has `user_id`. Group-scoped memory rows (facts, entities, episodes from a WhatsApp group) have no owner and are scoped by `group_id` plus membership (ADR-0008). RLS policies use `current_setting('app.user_id')` set per transaction by the DAL. Household-shared rows are visible to members when `visibility = 'household'`. Application roles cannot bypass RLS; only the migration role can.
- **Encryption:**
  - At rest: EBS (v1) / RDS (later) and S3 encryption with KMS keys.
  - Application-level envelope encryption for OAuth refresh tokens and Baileys auth state: per-record data key (AES-256-GCM) wrapped by a KMS key; ciphertext + wrapped key stored; plaintext only in memory. One exception, for cost: a parent's own WhatsApp session (ADR-0030 §3) seals its Signal keys with one data key per session, wrapped by KMS and stored once on the session's row.
- **Media:** S3 bucket with SSE-KMS, private, presigned URLs (≤5 min) for portal display; lifecycle expiry for raw voice notes after transcription (default 30 days, configurable).
- **Source documents:** email bodies and forwards stored as untrusted documents with retention limits; deleted with the account.
- **Search:** pgvector (HNSW) + Postgres full-text search, combined by reciprocal rank fusion.
- **Audit:** append-only `audit_event` table for consent, connections, approvals, outward actions, deletions; retained ≥1 year (DPDP Rules: processing logs ≥1 year).

## Consequences

- Positive: database-enforced isolation; leaked dumps don't leak tokens; one backup story.
- Negative: RLS adds care in queries and testing; envelope encryption adds a KMS call per token use (cache data keys briefly in memory).
- Follow-ups: RLS test suite proving user A cannot read user B; key rotation runbook.

## References

- [pgvector](https://github.com/pgvector/pgvector) · [Drizzle RLS](https://orm.drizzle.team/docs/rls)
- [platform-constraints.md §6](../research/platform-constraints.md) (DPDP log retention)

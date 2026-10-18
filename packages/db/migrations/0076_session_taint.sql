ALTER TABLE "app"."notes" ADD COLUMN "tainted_turn" boolean;--> statement-breakpoint
ALTER TABLE "app"."cli_sessions" ADD COLUMN "tainted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."cli_sessions" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
-- Sessions live before this migration: unknown, so tainted (they rotate once idle), like older notes.
UPDATE "app"."cli_sessions" SET "tainted_at" = now() WHERE "retired_at" IS NULL;

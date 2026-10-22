ALTER TABLE "app"."week_items" ADD COLUMN "family_item" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Items already handed over stay family items (ADR-0022 amendment, 2026-10-21), including one a
-- handover moved onto a busy/free calendar (live run 3).
UPDATE "app"."week_items" SET "family_item" = true WHERE "owner_changed_at" IS NOT NULL;

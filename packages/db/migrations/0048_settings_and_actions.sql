CREATE TYPE "app"."summary_level" AS ENUM('full', 'less');--> statement-breakpoint
ALTER TABLE "app"."action_executions" DROP CONSTRAINT "action_executions_authorised";--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "summary_at" text DEFAULT '18:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "summary_level" "app"."summary_level" DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "quiet_start" text;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "quiet_end" text;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "email_backup" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD COLUMN "undo" jsonb;--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD COLUMN "undone_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "action_executions_user_created_idx" ON "app"."action_executions" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_summary_at" CHECK (summary_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_quiet_hours" CHECK ((quiet_start is null) = (quiet_end is null) and (quiet_start is null or (quiet_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and quiet_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and quiet_start <> quiet_end)));--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD CONSTRAINT "action_executions_authorised" CHECK ("app"."action_executions"."approval_id" is not null or "app"."action_executions"."grant_id" is not null or "app"."action_executions"."auto");
ALTER TABLE "app"."messages" ADD COLUMN "reaction" text;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD COLUMN "revision_of" text;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD COLUMN "deleted_at" timestamp with time zone;
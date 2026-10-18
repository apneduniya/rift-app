ALTER TABLE "app"."ai_plans" ADD COLUMN "preferred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."ai_plans" ADD COLUMN "limited_until" timestamp with time zone;
ALTER TYPE "app"."auth_provider" ADD VALUE 'email';--> statement-breakpoint
CREATE TABLE "app"."email_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email_hash" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "email_codes_expiry_after_creation" CHECK ("app"."email_codes"."expires_at" > "app"."email_codes"."created_at")
);
--> statement-breakpoint
ALTER TABLE "app"."email_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- Step 3 is now "connect apps" (optional; Google Calendar and Gmail first). Hand-edited: rename
-- in place instead of drizzle-kit's drop and recreate, so existing rows keep their step.
ALTER TYPE "app"."onboarding_step" RENAME VALUE 'google_data' TO 'apps';--> statement-breakpoint
CREATE INDEX "email_codes_email_idx" ON "app"."email_codes" USING btree ("email_hash","created_at");
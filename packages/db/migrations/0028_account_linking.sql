CREATE TABLE "app"."rate_limits" (
	"bucket" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_bucket_window_start_pk" PRIMARY KEY("bucket","window_start")
);
--> statement-breakpoint
ALTER TABLE "app"."rate_limits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."user_emails" (
	"email" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"verified_via" "app"."auth_provider" NOT NULL,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_emails_normalized" CHECK ("app"."user_emails"."email" = lower(btrim("app"."user_emails"."email")))
);
--> statement-breakpoint
ALTER TABLE "app"."user_emails" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."users" ADD COLUMN "onboarding_activity_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."users" ADD COLUMN "setup_reminders_off_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."auth_identities" ADD COLUMN "email_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."web_sessions" ADD COLUMN "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."user_emails" ADD CONSTRAINT "user_emails_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rate_limits_window_idx" ON "app"."rate_limits" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "user_emails_user_idx" ON "app"."user_emails" USING btree ("user_id");--> statement-breakpoint
CREATE POLICY "user_emails_owner_read" ON "app"."user_emails" AS PERMISSIVE FOR SELECT TO public USING ("app"."user_emails"."user_id" = app_private.current_user_id());
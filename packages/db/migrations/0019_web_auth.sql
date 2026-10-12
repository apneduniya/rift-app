CREATE TYPE "app"."auth_provider" AS ENUM('google');--> statement-breakpoint
CREATE TABLE "app"."auth_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "app"."auth_provider" NOT NULL,
	"subject" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."auth_identities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."web_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "web_sessions_expiry_after_creation" CHECK ("app"."web_sessions"."expires_at" > "app"."web_sessions"."created_at")
);
--> statement-breakpoint
ALTER TABLE "app"."web_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."invites" ADD COLUMN "hold_email" text;--> statement-breakpoint
ALTER TABLE "app"."invites" ADD COLUMN "held_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."auth_identities" ADD CONSTRAINT "auth_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."web_sessions" ADD CONSTRAINT "web_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "auth_identities_subject_uq" ON "app"."auth_identities" USING btree ("provider","subject");--> statement-breakpoint
CREATE INDEX "auth_identities_user_idx" ON "app"."auth_identities" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "web_sessions_token_hash_uq" ON "app"."web_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "web_sessions_user_idx" ON "app"."web_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE POLICY "auth_identities_owner_read" ON "app"."auth_identities" AS PERMISSIVE FOR SELECT TO public USING ("app"."auth_identities"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "auth_identities_owner_insert" ON "app"."auth_identities" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."auth_identities"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "web_sessions_owner_read" ON "app"."web_sessions" AS PERMISSIVE FOR SELECT TO public USING ("app"."web_sessions"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "web_sessions_owner_insert" ON "app"."web_sessions" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."web_sessions"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "web_sessions_owner_update" ON "app"."web_sessions" AS PERMISSIVE FOR UPDATE TO public USING ("app"."web_sessions"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."web_sessions"."user_id" = app_private.current_user_id());
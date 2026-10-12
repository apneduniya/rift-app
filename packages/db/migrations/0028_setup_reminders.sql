CREATE TABLE "app"."email_sends" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"provider_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."email_sends" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."email_suppressions" (
	"email" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."email_suppressions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."email_sends" ADD CONSTRAINT "email_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_sends_user_kind_uq" ON "app"."email_sends" USING btree ("user_id","kind");--> statement-breakpoint
CREATE INDEX "email_suppressions_created_idx" ON "app"."email_suppressions" USING btree ("created_at");--> statement-breakpoint
CREATE POLICY "email_sends_owner_read" ON "app"."email_sends" AS PERMISSIVE FOR SELECT TO public USING ("app"."email_sends"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "email_sends_owner_insert" ON "app"."email_sends" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."email_sends"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "email_sends_owner_update" ON "app"."email_sends" AS PERMISSIVE FOR UPDATE TO public USING ("app"."email_sends"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."email_sends"."user_id" = app_private.current_user_id());
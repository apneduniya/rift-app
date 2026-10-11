CREATE TYPE "app"."turn_status" AS ENUM('assembling', 'dispatched', 'running', 'completed', 'failed', 'interrupted');--> statement-breakpoint
CREATE TABLE "app"."cli_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"scope" text NOT NULL,
	"resume_id" text NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."cli_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."turns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"status" "app"."turn_status" DEFAULT 'assembling' NOT NULL,
	"provider" text,
	"outcome" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."turns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."cli_sessions" ADD CONSTRAINT "cli_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."turns" ADD CONSTRAINT "turns_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."turns" ADD CONSTRAINT "turns_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "app"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cli_sessions_live_uq" ON "app"."cli_sessions" USING btree ("user_id","provider","scope") WHERE "app"."cli_sessions"."retired_at" is null;--> statement-breakpoint
CREATE INDEX "turns_conversation_idx" ON "app"."turns" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE POLICY "cli_sessions_owner" ON "app"."cli_sessions" AS PERMISSIVE FOR ALL TO public USING ("app"."cli_sessions"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."cli_sessions"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "turns_owner" ON "app"."turns" AS PERMISSIVE FOR ALL TO public USING ("app"."turns"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."turns"."user_id" = app_private.current_user_id());--> statement-breakpoint
ALTER TABLE app.turns FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.cli_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER turns_touch BEFORE UPDATE ON app.turns FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER cli_sessions_touch BEFORE UPDATE ON app.cli_sessions FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.turns, app.cli_sessions TO rift_app;

CREATE TYPE "app"."routine_mode" AS ENUM('do_it', 'draft_for_me', 'just_tell_me');--> statement-breakpoint
CREATE TYPE "app"."routine_status" AS ENUM('proposed', 'active', 'paused', 'deleted');--> statement-breakpoint
CREATE TYPE "app"."run_outcome" AS ENUM('nothing_to_report', 'result', 'blocked', 'interrupted', 'failed');--> statement-breakpoint
CREATE TABLE "app"."pages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"run_id" uuid,
	"doc" jsonb NOT NULL,
	"title" text NOT NULL,
	"data_classes" text[] DEFAULT '{}'::text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."pages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."routine_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"routine_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"template_version" integer NOT NULL,
	"turn_id" uuid,
	"outcome" "app"."run_outcome",
	"urgency" text,
	"reason" text,
	"result" jsonb,
	"needs_ok" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"data_classes" text[] DEFAULT '{}'::text[] NOT NULL,
	"delivered_message_id" uuid,
	"gate_decision" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."routine_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."routines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"template_slug" text NOT NULL,
	"template_version" integer NOT NULL,
	"name" text NOT NULL,
	"instructions" text,
	"schedule_rrule" text,
	"schedule_at" text,
	"time_zone" text NOT NULL,
	"next_run_at" timestamp with time zone,
	"mode" "app"."routine_mode" DEFAULT 'do_it' NOT NULL,
	"manifest" jsonb NOT NULL,
	"status" "app"."routine_status" DEFAULT 'proposed' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"created_by_turn" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."routines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."outbox_messages" ADD COLUMN "deliver_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."outbox_messages" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."pages" ADD CONSTRAINT "pages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."pages" ADD CONSTRAINT "pages_run_id_routine_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "app"."routine_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."routine_runs" ADD CONSTRAINT "routine_runs_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "app"."routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."routine_runs" ADD CONSTRAINT "routine_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."routines" ADD CONSTRAINT "routines_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pages_token_uq" ON "app"."pages" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "routine_runs_once_uq" ON "app"."routine_runs" USING btree ("routine_id","scheduled_for");--> statement-breakpoint
CREATE INDEX "routine_runs_turn_idx" ON "app"."routine_runs" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX "routines_due_idx" ON "app"."routines" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE POLICY "owner_all" ON "app"."pages" AS PERMISSIVE FOR ALL TO public USING ("app"."pages"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."pages"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "owner_all" ON "app"."routine_runs" AS PERMISSIVE FOR ALL TO public USING ("app"."routine_runs"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."routine_runs"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "owner_all" ON "app"."routines" AS PERMISSIVE FOR ALL TO public USING ("app"."routines"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."routines"."user_id" = app_private.current_user_id());
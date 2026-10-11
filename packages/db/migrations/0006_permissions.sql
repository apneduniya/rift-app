CREATE TYPE "app"."approval_state" AS ENUM('pending', 'approved', 'declined', 'expired', 'executed', 'failed');--> statement-breakpoint
CREATE TYPE "app"."execution_status" AS ENUM('started', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "app"."grant_kind" AS ENUM('once', 'chat', 'task', 'recipient', 'household', 'domain', 'site', 'routine', 'calendar', 'time_window');--> statement-breakpoint
CREATE TYPE "app"."grant_via" AS ENUM('card', 'chat', 'portal', 'routine');--> statement-breakpoint
CREATE TABLE "app"."action_executions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"approval_id" uuid,
	"grant_id" uuid,
	"capability" text NOT NULL,
	"tool" text NOT NULL,
	"action_hash" text NOT NULL,
	"status" "app"."execution_status" DEFAULT 'started' NOT NULL,
	"evidence" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "action_executions_authorised" CHECK ("app"."action_executions"."approval_id" is not null or "app"."action_executions"."grant_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "app"."action_executions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."approval_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"tool" text NOT NULL,
	"action_hash" text NOT NULL,
	"preview" jsonb NOT NULL,
	"offer" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" "app"."approval_state" DEFAULT 'pending' NOT NULL,
	"turn_id" uuid,
	"run_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_via" "app"."grant_via",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."approval_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"kind" "app"."grant_kind" NOT NULL,
	"scope" jsonb NOT NULL,
	"account" text,
	"content_bounds" jsonb,
	"action_hash" text,
	"expires_at" timestamp with time zone,
	"max_uses" integer,
	"uses" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_via" "app"."grant_via" NOT NULL,
	"source_approval_id" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grants_once_is_exact" CHECK ("app"."grants"."kind" <> 'once' or ("app"."grants"."action_hash" is not null and "app"."grants"."max_uses" = 1)),
	CONSTRAINT "grants_bounded" CHECK ("app"."grants"."expires_at" is not null or "app"."grants"."kind" in ('household', 'routine', 'calendar')),
	CONSTRAINT "grants_uses_within_max" CHECK ("app"."grants"."max_uses" is null or "app"."grants"."uses" <= "app"."grants"."max_uses")
);
--> statement-breakpoint
ALTER TABLE "app"."grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD CONSTRAINT "action_executions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD CONSTRAINT "action_executions_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "app"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."action_executions" ADD CONSTRAINT "action_executions_grant_id_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "app"."grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."approval_requests" ADD CONSTRAINT "approval_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."grants" ADD CONSTRAINT "grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "action_executions_idempotency_uq" ON "app"."action_executions" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "approval_requests_user_state_idx" ON "app"."approval_requests" USING btree ("user_id","state");--> statement-breakpoint
CREATE INDEX "grants_user_capability_idx" ON "app"."grants" USING btree ("user_id","capability");--> statement-breakpoint
CREATE POLICY "action_executions_owner_read" ON "app"."action_executions" AS PERMISSIVE FOR SELECT TO public USING ("app"."action_executions"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "action_executions_owner_insert" ON "app"."action_executions" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."action_executions"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "action_executions_owner_update" ON "app"."action_executions" AS PERMISSIVE FOR UPDATE TO public USING ("app"."action_executions"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."action_executions"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "approval_requests_owner_read" ON "app"."approval_requests" AS PERMISSIVE FOR SELECT TO public USING ("app"."approval_requests"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "approval_requests_owner_insert" ON "app"."approval_requests" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."approval_requests"."user_id" = app_private.current_user_id() and "app"."approval_requests"."state" = 'pending');--> statement-breakpoint
CREATE POLICY "grants_owner_read" ON "app"."grants" AS PERMISSIVE FOR SELECT TO public USING ("app"."grants"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "grants_owner_insert" ON "app"."grants" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."grants"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "grants_owner_update" ON "app"."grants" AS PERMISSIVE FOR UPDATE TO public USING ("app"."grants"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."grants"."user_id" = app_private.current_user_id());
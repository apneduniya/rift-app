CREATE TYPE "app"."account_label" AS ENUM('personal', 'work', 'other');--> statement-breakpoint
CREATE TYPE "app"."account_provider" AS ENUM('google');--> statement-breakpoint
CREATE TYPE "app"."account_status" AS ENUM('ok', 'needs_reauth', 'revoked');--> statement-breakpoint
CREATE TYPE "app"."ai_plan_status" AS ENUM('connecting', 'connected', 'signed_out', 'removed');--> statement-breakpoint
CREATE TYPE "app"."ai_provider" AS ENUM('claude', 'codex');--> statement-breakpoint
CREATE TABLE "app"."ai_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"household_id" uuid,
	"provider" "app"."ai_provider" NOT NULL,
	"plan_type" text,
	"status" "app"."ai_plan_status" DEFAULT 'connecting' NOT NULL,
	"shared_with_household" boolean DEFAULT false NOT NULL,
	"box_id" text,
	"signed_in_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_plans_shared_needs_household" CHECK (not "app"."ai_plans"."shared_with_household" or "app"."ai_plans"."household_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "app"."ai_plans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."connected_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "app"."account_provider" NOT NULL,
	"provider_account_id" text NOT NULL,
	"email" text NOT NULL,
	"label" "app"."account_label" DEFAULT 'personal' NOT NULL,
	"scopes" text[] NOT NULL,
	"refresh_token_envelope" text,
	"status" "app"."account_status" DEFAULT 'ok' NOT NULL,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connected_accounts_envelope_shape" CHECK ("app"."connected_accounts"."refresh_token_envelope" is null or "app"."connected_accounts"."refresh_token_envelope" like '{"v":1,%')
);
--> statement-breakpoint
ALTER TABLE "app"."connected_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."ai_plans" ADD CONSTRAINT "ai_plans_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ai_plans" ADD CONSTRAINT "ai_plans_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."connected_accounts" ADD CONSTRAINT "connected_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_plans_owner_idx" ON "app"."ai_plans" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_plans_one_live_per_provider_uq" ON "app"."ai_plans" USING btree ("owner_user_id","provider") WHERE "app"."ai_plans"."status" <> 'removed';--> statement-breakpoint
CREATE UNIQUE INDEX "connected_accounts_provider_account_uq" ON "app"."connected_accounts" USING btree ("user_id","provider","provider_account_id");--> statement-breakpoint
CREATE POLICY "ai_plans_read" ON "app"."ai_plans" AS PERMISSIVE FOR SELECT TO public USING ("app"."ai_plans"."owner_user_id" = app_private.current_user_id()
        or ("app"."ai_plans"."shared_with_household" and "app"."ai_plans"."household_id" in (select app_private.my_household_ids())));--> statement-breakpoint
CREATE POLICY "ai_plans_owner_insert" ON "app"."ai_plans" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."ai_plans"."owner_user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "ai_plans_owner_update" ON "app"."ai_plans" AS PERMISSIVE FOR UPDATE TO public USING ("app"."ai_plans"."owner_user_id" = app_private.current_user_id()) WITH CHECK ("app"."ai_plans"."owner_user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "connected_accounts_owner" ON "app"."connected_accounts" AS PERMISSIVE FOR ALL TO public USING ("app"."connected_accounts"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."connected_accounts"."user_id" = app_private.current_user_id());